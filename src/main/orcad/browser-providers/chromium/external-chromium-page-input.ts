import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { assertClipboardTextWriteWithinLimitWithYield } from '#shared/clipboard/clipboard-text'
import { BrowserError } from '../../../browser/browser-error'
import {
  CHECKED_STATE_FUNCTION,
  FILL_ELEMENT_FUNCTION,
  FOCUS_ELEMENT_FUNCTION,
  SELECT_ALL_ELEMENT_FUNCTION,
  SELECT_OPTION_TARGET_FUNCTION
} from '../../../browser/cdp/input/browser-element-functions'
import { PASSWORD_VALUE_MASK } from '../../../browser/cdp/snapshots/password-ax-mask'
import { typedInputSteps } from '../../../browser/cdp/input/cdp-keyboard-us-layout'
import {
  runExternalChromiumMouseInput,
  type ExternalChromiumCdpContext
} from './external-chromium-mouse-input'
import {
  agentBrowserError,
  agentBrowserEvalCommand,
  type AgentBrowserStep,
  type ExternalChromiumBrowserSession
} from './external-chromium-browser-session'
import { isPlainRecord } from '#shared/validation/plain-record'

export type PageInputSession = Pick<ExternalChromiumBrowserSession, 'run' | 'runSteps'>

const ElementCallResult = lazyZodSchema(() =>
  z.object({
    result: z.object({ reached: z.boolean(), outcome: z.unknown().optional() })
  })
)

// Bounds how long one helper process runs while typing.
const MAX_KEY_COMMANDS_PER_RUN = 256

// agent-browser owns the only CDP connection, so Orca reaches the element behind a ref through the
// helper's own `get attr` call on it: getAttribute is wrapped to record `this` for one unique name.
function captureScript(key: string): string {
  return `(() => {
  const state = { element: null, hooks: [] };
  // Published before any wrap, so the unwrap step always finds what to restore.
  Object.defineProperty(window, ${JSON.stringify(key)}, { value: state, configurable: true });
  const wrap = (win) => {
    try {
      const proto = win.Element.prototype;
      const original = proto.getAttribute;
      const hook = function (name) {
        if (name === ${JSON.stringify(key)}) { state.element = this; state.HTMLElement = win.HTMLElement; }
        return original.apply(this, arguments);
      };
      proto.getAttribute = hook;
      state.hooks.push([proto, original, hook]);
    } catch {}
    // A cross-origin frame can still hold frames of this page's origin.
    for (let index = 0; index < win.frames.length; index++) wrap(win.frames[index]);
  };
  wrap(window);
})()`
}

// Unwraps first, so the page is restored even when the element function throws.
function callScript(key: string, functionDeclaration: string, args: unknown[]): string {
  return `(async () => {
  const state = window[${JSON.stringify(key)}];
  if (!state) return { reached: false };
  delete window[${JSON.stringify(key)}];
  for (const [proto, original, hook] of state.hooks) {
    if (proto.getAttribute === hook) proto.getAttribute = original;
  }
  // An element made in a frame is not an instance of this page's HTMLElement.
  const { element, HTMLElement } = state;
  if (!element) return { reached: false };
  return { reached: true, outcome: await (${functionDeclaration}).apply(element, ${JSON.stringify(args)}) };
})()`
}

function stepResult(step: AgentBrowserStep | undefined): unknown {
  if (!step?.success) {
    throw agentBrowserError(step?.error)
  }
  return step.result
}

// The forms agent-browser reads as a snapshot ref; everything else is a selector.
const SNAPSHOT_REF = /^\p{White_Space}*(?:(?:@|ref=)e\d*|e\d+)\p{White_Space}*$/u

/** Refuses what Chrome cannot parse, unless the page taught its own lookup to read it. */
function selectorCheckCommand(selector: string): string[] {
  const text = JSON.stringify(selector.replace(/^xpath=/, ''))
  const [parse, lookup] = selector.startsWith('xpath=')
    ? [
        `XPathEvaluator().createExpression(${text})`,
        `evaluate(${text}, document, null, 9, null).singleNodeValue`
      ]
    : [`DocumentFragment().querySelector(${text})`, `querySelector(${text})`]
  // As numbers, because agent-browser rewords an error that holds a word such as "timeout".
  return agentBrowserEvalCommand(`try {
    void new ${parse}
  } catch {
    try {
      void document.${lookup}
    } catch (error) {
      const codes = [...String(error)].map((character) => character.codePointAt(0))
      throw new DOMException(codes, 'OrcaSelectorError')
    }
  }`)
}

/**
 * When a selector lookup throws, agent-browser takes the error for the element: `fill` types into
 * the focused field. So each selector is checked first, in the same helper run as the command.
 */
export function createSelectorCheckingSession(
  session: PageInputSession,
  selectors: readonly unknown[]
): PageInputSession {
  let checks = selectors
    .filter((value): value is string => typeof value === 'string' && !SNAPSHOT_REF.test(value))
    .map(selectorCheckCommand)
  const runSteps: PageInputSession['runSteps'] = async (commands, options) => {
    const startedAt = Date.now()
    const steps = await session.runSteps([...checks, ...commands], options)
    const failed = steps.slice(0, checks.length).find((step) => !step.success)
    const thrown = /^Evaluation error: OrcaSelectorError: ([\d,]+)$/.exec(failed?.error ?? '')?.[1]
    if (thrown) {
      const message = thrown.replace(/(\d+),?/g, (_, code) => String.fromCodePoint(Number(code)))
      throw new BrowserError('browser_error', `CDP error (Runtime.evaluate): ${message}`)
    }
    const results = steps.slice(checks.length)
    checks = []
    if (!failed || results.length > 0) {
      return results
    }
    if (failed.code === 'outcome_unknown' && Date.now() - startedAt > 25_000) {
      // The page left agent-browser waiting for 30 s. Asking again would double that.
      throw agentBrowserError(failed.error)
    }
    // An open dialog or a removed frame: the command has its own answer to that.
    return session.runSteps(commands, options)
  }
  return checks.length === 0
    ? session
    : {
        runSteps,
        run: async (command, options) =>
          stepResult((await runSteps([command], { ...options, bail: true }))[0])
      }
}

function elementKey(): string {
  return `__orcaElement${randomUUID().replaceAll('-', '')}`
}

function captureCommands(key: string, element: string): string[][] {
  return [agentBrowserEvalCommand(captureScript(key)), ['get', 'attr', element, key]]
}

/**
 * Runs a browser-element-functions action on the element the helper resolves. Returns false when
 * the element sits in a cross-origin frame, which page script cannot reach.
 */
async function actOnElement(
  session: PageInputSession,
  element: string,
  action: string,
  functionDeclaration: string,
  args: unknown[] = []
): Promise<{ reached: boolean; outcome?: unknown }> {
  const key = elementKey()
  // No --bail: the last step must run to unwrap getAttribute even when the ref is stale.
  const [capture, read, call] = await session.runSteps([
    ...captureCommands(key, element),
    agentBrowserEvalCommand(callScript(key, functionDeclaration, args))
  ])
  stepResult(read)
  // The page may have removed the chosen frame; the helper can still focus a ref outside it.
  if (action === 'focus' && !capture?.success && !call?.success) {
    return { reached: false }
  }
  const { result } = ElementCallResult.parse(stepResult(call))
  if (!result.reached) {
    return { reached: false }
  }
  const { outcome } = result
  throwRefusal(action, element, outcome)
  return { reached: true, outcome }
}

/** An element function says in words why it could not do its work. */
function throwRefusal(action: string, element: string, outcome: unknown): void {
  if (typeof outcome === 'string') {
    throw new BrowserError(
      'browser_element_not_interactable',
      `Cannot ${action} ${element}: ${outcome}`
    )
  }
}

/** The helper clicks and reports success. The very element it clicked tells whether the page let it stand. */
async function check(session: PageInputSession, element: string, checked: boolean): Promise<void> {
  const key = elementKey()
  const command = checked ? 'check' : 'uncheck'
  const [, read, click, look] = await session.runSteps([
    ...captureCommands(key, element),
    [command, element],
    agentBrowserEvalCommand(callScript(key, CHECKED_STATE_FUNCTION, [checked]))
  ])
  stepResult(read)
  stepResult(click)
  // A change that opens another page leaves nothing to look at.
  if (look?.success) {
    throwRefusal(command, element, ElementCallResult.parse(look.result).result.outcome)
  }
}

async function fill(
  session: PageInputSession,
  element: string,
  value: string,
  action: string
): Promise<void> {
  if ((await actOnElement(session, element, action, FILL_ELEMENT_FUNCTION, [value])).reached) {
    return
  }
  await session.run(['fill', element, value])
}

function selectAllShortcut(): string {
  return process.platform === 'darwin' ? 'Meta+a' : 'Control+a'
}

async function selectAll(session: PageInputSession, element: string): Promise<void> {
  const { reached, outcome } = await actOnElement(
    session,
    element,
    'select all in',
    SELECT_ALL_ELEMENT_FUNCTION
  )
  if (!reached) {
    await session.run(['focus', element])
  }
  // Code editors select their whole document from the shortcut, beyond the DOM they render;
  // an element that can't take focus keeps the DOM selection instead.
  if (!reached || outcome === true) {
    await session.run(['press', selectAllShortcut()])
  }
}

// The helper's `keyboard type` inserts text without key events, which key-driven editors ignore.
async function type(
  session: PageInputSession,
  input: string,
  recheckAfterEnter: boolean
): Promise<void> {
  let commands: string[][] = []
  const flush = async (): Promise<void> => {
    if (commands.length === 0) {
      return
    }
    const steps = await session.runSteps(commands, { bail: true })
    commands = []
    if (steps.length === 0) {
      throw agentBrowserError(null)
    }
    steps.forEach(stepResult)
  }
  for (const step of typedInputSteps(input)) {
    // Text no US key types (emoji, accents) goes in like a paste.
    if (typeof step === 'string' || step.keyCode === 229) {
      commands.push(['keyboard', 'inserttext', typeof step === 'string' ? step : step.key])
    } else {
      // Shift is the only modifier a typed character carries; pages read it from the keydown.
      commands.push(['press', step.modifiers & 8 ? `Shift+${step.key}` : step.key])
    }
    // Enter can submit and navigate, so a guarded command checks again before what follows it.
    if (
      commands.length >= MAX_KEY_COMMANDS_PER_RUN ||
      (recheckAfterEnter && typeof step !== 'string' && step.key === 'Enter')
    ) {
      await flush()
    }
  }
  await flush()
}

const CssValueReadResult = lazyZodSchema(() =>
  z.object({
    result: z.object({ found: z.boolean(), value: z.string().optional() })
  })
)

function readCssSelectorValueScript(selector: string): string {
  return `(() => {
  try {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { found: false };
    const value = typeof el.value === 'string' ? el.value : '';
    if (el.localName?.toLowerCase() === 'input' && el.type === 'password') {
      return { found: true, value: value.length > 0 ? ${JSON.stringify(PASSWORD_VALUE_MASK)} : '' };
    }
    return { found: true, value };
  } catch {
    return { found: false };
  }
})()`
}

function readAttrString(result: unknown): string {
  if (typeof result === 'string') {
    return result
  }
  return isPlainRecord(result) && typeof result.value === 'string' ? result.value : ''
}

function maskPasswordGetValue(valueResult: unknown): unknown {
  if (typeof valueResult === 'string') {
    return valueResult.length > 0 ? PASSWORD_VALUE_MASK : ''
  }
  if (isPlainRecord(valueResult) && typeof valueResult.value === 'string') {
    return { ...valueResult, value: valueResult.value.length > 0 ? PASSWORD_VALUE_MASK : '' }
  }
  return valueResult
}

async function readElementValueSafely(
  session: PageInputSession,
  selector: string,
  childFrameScoped: boolean
): Promise<unknown> {
  // CSS selectors read type and value atomically on one DOM node when targeting the main frame.
  if (!childFrameScoped && !selector.startsWith('@') && !selector.startsWith('ref=')) {
    try {
      const evaluated = CssValueReadResult.safeParse(
        await session.run(agentBrowserEvalCommand(readCssSelectorValueScript(selector)))
      )
      if (evaluated.success && evaluated.data.result.found) {
        return { value: evaluated.data.result.value ?? '' }
      }
    } catch {
      // Fall through so agent-browser resolves special selectors or surfaces page errors normally.
    }
  }
  // Refs bind to a single backendNodeId; sandwich type checks catch in-place type toggles too.
  const [beforeTypeStep, valueStep, afterTypeStep] = await session.runSteps(
    [
      ['get', 'attr', selector, 'type'],
      ['get', 'value', selector],
      ['get', 'attr', selector, 'type']
    ],
    { bail: true }
  )
  const beforeType = readAttrString(stepResult(beforeTypeStep)).toLowerCase()
  const valueResult = stepResult(valueStep)
  const afterType = readAttrString(stepResult(afterTypeStep)).toLowerCase()
  if (beforeType === 'password' || afterType === 'password' || beforeType !== afterType) {
    return maskPasswordGetValue(valueResult)
  }
  return valueResult
}

/** Fill, clear, select, select-all, focus, type, and pointer actions; null for other methods. */
export async function runExternalChromiumPageInput(
  session: PageInputSession,
  method: string,
  params: Record<string, unknown>,
  cdpContext?: ExternalChromiumCdpContext
): Promise<unknown> {
  const element = String(params.element ?? '')
  switch (method) {
    case 'browserFill': {
      const value = String(params.value ?? '')
      await assertClipboardTextWriteWithinLimitWithYield(value)
      await fill(session, element, value, 'fill')
      return { filled: element }
    }
    case 'browserClear':
      await fill(session, element, '', 'clear')
      return { cleared: element }
    case 'browserSelect': {
      const value = String(params.value ?? '')
      // The helper reports success for any element; only a <select> has options to choose.
      await actOnElement(session, element, 'select an option in', SELECT_OPTION_TARGET_FUNCTION, [
        value
      ])
      await session.run(['select', element, value])
      return { selected: value }
    }
    case 'browserCheck': {
      const checked = params.checked !== false
      await check(session, element, checked)
      return { checked }
    }
    case 'browserSelectAll':
      await selectAll(session, element)
      return { selected: element }
    case 'browserFocus': {
      // The helper reports success whether or not focus moved, so it gets only what this cannot judge:
      // an element's own focus(), which may act later or throw, and a page that breaks the check.
      const check = `function () {
  try {
    const own = this instanceof HTMLElement ? this.focus !== HTMLElement.prototype.focus : Object.hasOwn(this, 'focus');
    if (!own || this.matches(':disabled')) return (${FOCUS_ELEMENT_FUNCTION}).call(this);
  } catch {}
  return false;
}`
      const { reached, outcome } = await actOnElement(session, element, 'focus', check)
      if (!reached || outcome === false) {
        await session.run(['focus', element])
      }
      return { focused: element }
    }
    case 'browserType': {
      const input = String(params.input ?? '')
      await assertClipboardTextWriteWithinLimitWithYield(input)
      await type(session, input, typeof params.expectUrl === 'string')
      return { typed: true }
    }
    case 'browserGet': {
      if (params.what !== 'value' || typeof params.selector !== 'string') {
        return null
      }
      return readElementValueSafely(session, params.selector, cdpContext?.childFrameScoped === true)
    }
    case 'browserMouseClick':
    case 'browserMouseDown':
    case 'browserMouseUp':
      return runExternalChromiumMouseInput(session, method, params, cdpContext)
    default:
      return null
  }
}
