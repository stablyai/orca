import type {
  BrowserCheckResult,
  BrowserClearResult,
  BrowserClickResult,
  BrowserDragResult,
  BrowserFillResult,
  BrowserFocusResult,
  BrowserHoverResult,
  BrowserKeypressResult,
  BrowserSelectAllResult,
  BrowserSelectResult,
  BrowserTypeResult,
  BrowserUploadResult
} from '../../shared/browser/runtime/runtime-browser-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { getFlagOrStdinPayload } from '../arguments/flag-or-stdin-payload'
import { resolveRepoPathArgument } from '../projects/repo-path-arguments'
import { printResult } from '../output/command-result-output'
import {
  getOptionalMouseButtonFlag,
  getOptionalNumberFlag,
  getOptionalStringFlagAllowingEmpty,
  getRequiredFiniteNumber,
  getRequiredStringFlag,
  getRequiredStringFlagAllowingEmpty
} from '../arguments/flags'
import { getBrowserCommandTarget } from './browser-command-target'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { RuntimeClientError } from '../runtime/connection/types'
import { BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY } from '../../shared/browser/runtime/browser-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  atomicMouseClickIncompatibleMessage,
  dispatchPositionedMouseButton,
  getOptionalElementTargetFlag,
  getOptionalMouseClickButtonFlag,
  getOptionalMousePositionFlags,
  getRequiredElementTargetFlag
} from './browser-interact-flags'

const mouseButtonHandler =
  (method: 'browser.mouseDown' | 'browser.mouseUp', verb: 'pressed' | 'released'): CommandHandler =>
  async ({ flags, client, cwd, json }) => {
    const button = getOptionalMouseButtonFlag(flags, 'button')
    const position = getOptionalMousePositionFlags(flags)
    const runtimeCapabilities =
      position.x !== undefined
        ? ((await client.call<RuntimeStatus>('status.get')).result.capabilities ?? [])
        : undefined
    const target = await getBrowserCommandTarget(flags, cwd, client, { runtimeCapabilities })
    const result = await dispatchPositionedMouseButton({
      client,
      method,
      button,
      position,
      target,
      runtimeCapabilities,
      serverFlag: followUpServerFlag(flags)
    })
    printResult(result, json, () =>
      position.x !== undefined
        ? `Mouse button ${button ?? 'left'} ${verb} at ${position.x},${position.y}`
        : `Mouse button ${button ?? 'left'} ${verb}`
    )
  }

const checkHandler =
  (checked: boolean): CommandHandler =>
  async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserCheckResult>('browser.check', {
      element,
      checked,
      ...target
    })
    printResult(result, json, (v) => (v.checked ? `Checked ${element}` : `Unchecked ${element}`))
  }

export const BROWSER_INTERACT_HANDLERS: Record<string, CommandHandler> = {
  click: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserClickResult>('browser.click', { element, ...target })
    printResult(result, json, (v) => `Clicked ${v.clicked}`)
  },
  dblclick: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.dblclick', { element, ...target })
    printResult(result, json, () => `Double-clicked ${element}`)
  },
  fill: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const value = await getFlagOrStdinPayload(flags, 'value', { trimTrailingNewline: true })
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserFillResult>('browser.fill', {
      element,
      value,
      ...target
    })
    printResult(result, json, (v) => `Filled ${v.filled}`)
  },
  type: async ({ flags, client, cwd, json }) => {
    const input = getRequiredStringFlag(flags, 'input')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserTypeResult>('browser.type', { input, ...target })
    printResult(result, json, () => 'Typed input')
  },
  select: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const value = getRequiredStringFlagAllowingEmpty(flags, 'value')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserSelectResult>('browser.select', {
      element,
      value,
      ...target
    })
    printResult(result, json, (v) => `Selected ${v.selected}`)
  },
  check: checkHandler(true),
  uncheck: checkHandler(false),
  focus: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserFocusResult>('browser.focus', { element, ...target })
    printResult(result, json, (v) => `Focused ${v.focused}`)
  },
  clear: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserClearResult>('browser.clear', { element, ...target })
    printResult(result, json, (v) => `Cleared ${v.cleared}`)
  },
  'select-all': async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserSelectAllResult>('browser.selectAll', {
      element,
      ...target
    })
    printResult(result, json, (v) => `Selected all in ${v.selected}`)
  },
  keypress: async ({ flags, client, cwd, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserKeypressResult>('browser.keypress', {
      key,
      ...target
    })
    printResult(result, json, (v) => `Pressed ${v.pressed}`)
  },
  hover: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserHoverResult>('browser.hover', { element, ...target })
    printResult(result, json, (v) => `Hovered ${v.hovered}`)
  },
  drag: async ({ flags, client, cwd, json }) => {
    const from = getRequiredStringFlag(flags, 'from')
    const to = getRequiredStringFlag(flags, 'to')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserDragResult>('browser.drag', { from, to, ...target })
    printResult(result, json, (v) => `Dragged ${v.dragged.from} → ${v.dragged.to}`)
  },
  upload: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const filesStr = getRequiredStringFlag(flags, 'files')
    const files = filesStr
      .split(',')
      .map((f) => f.trim())
      .filter(Boolean)
      // A paired runtime's pages read workspace-relative or server paths, so those pass as typed.
      .map((f) => (client.isRemote ? f : resolveRepoPathArgument(f, cwd, false)))
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserUploadResult>('browser.upload', {
      element,
      files,
      ...target
    })
    printResult(
      result,
      json,
      (v) =>
        `Uploaded ${v.uploaded} file(s)${v.frameUrl ? ` to a file input in ${v.frameUrl}` : ''}`
    )
  },
  scrollintoview: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.scrollIntoView', { element, ...target })
    printResult(result, json, () => `Scrolled ${element} into view`)
  },
  get: async ({ flags, client, cwd, json }) => {
    const what = getRequiredStringFlag(flags, 'what')
    const element = getOptionalElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.get', {
      what,
      selector: element,
      ...target
    })
    printResult(result, json, (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2)))
  },
  is: async ({ flags, client, cwd, json }) => {
    const what = getRequiredStringFlag(flags, 'what')
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.is', {
      what,
      selector: element,
      ...target
    })
    printResult(result, json, (v) => String(readElementState(v, what)))
  },
  inserttext: async ({ flags, client, cwd, json }) => {
    const text = getRequiredStringFlag(flags, 'text')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.keyboardInsertText', { text, ...target })
    printResult(result, json, () => 'Text inserted')
  },
  'mouse click': async ({ flags, client, cwd, json }) => {
    const x = getRequiredFiniteNumber(flags, 'x')
    const y = getRequiredFiniteNumber(flags, 'y')
    const button = getOptionalMouseClickButtonFlag(flags)
    const runtimeCapabilities = (await client.call<RuntimeStatus>('status.get')).result.capabilities
    const target = await getBrowserCommandTarget(flags, cwd, client, {
      requiredExpectUrlCapability: BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY,
      runtimeCapabilities
    })
    if (!runtimeCapabilities?.includes(BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        atomicMouseClickIncompatibleMessage(followUpServerFlag(flags))
      )
    }
    const result = await client.call<unknown>('browser.mouseClick', {
      x,
      y,
      button,
      ...target
    })
    printResult(result, json, () => `Mouse ${button ?? 'left'} clicked at ${x},${y}`)
  },
  'mouse move': async ({ flags, client, cwd, json }) => {
    const x = getRequiredFiniteNumber(flags, 'x')
    const y = getRequiredFiniteNumber(flags, 'y')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.mouseMove', { x, y, ...target })
    printResult(result, json, () => `Mouse moved to ${x},${y}`)
  },
  'mouse down': mouseButtonHandler('browser.mouseDown', 'pressed'),
  'mouse up': mouseButtonHandler('browser.mouseUp', 'released'),
  'mouse wheel': async ({ flags, client, cwd, json }) => {
    const dy = getRequiredFiniteNumber(flags, 'dy')
    const dx = getOptionalNumberFlag(flags, 'dx')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.mouseWheel', { dy, dx, ...target })
    printResult(result, json, () => `Mouse wheel scrolled dy=${dy}${dx != null ? ` dx=${dx}` : ''}`)
  },
  find: async ({ flags, client, cwd, json }) => {
    const locator = getRequiredStringFlag(flags, 'locator')
    const value = getRequiredStringFlag(flags, 'value')
    const action = getRequiredStringFlag(flags, 'action')
    const text = getOptionalStringFlagAllowingEmpty(flags, 'text')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.find', {
      locator,
      value,
      action,
      text,
      ...target
    })
    // Effects print under the result, so the JSON body leaves them out.
    printResult(result, json, (v) =>
      JSON.stringify(v, (key, value: unknown) => (key === 'effects' ? undefined : value), 2)
    )
  },
  download: async ({ flags, client, cwd, json }) => {
    const selector = getRequiredStringFlag(flags, 'selector')
    const path = resolveRepoPathArgument(
      getRequiredStringFlag(flags, 'path'),
      cwd,
      client.isRemote,
      'Remote browser download'
    )
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.download', { selector, path, ...target })
    printResult(result, json, () => `Downloaded to ${path}`)
  },
  highlight: async ({ flags, client, cwd, json }) => {
    const selector = getRequiredStringFlag(flags, 'selector')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.highlight', { selector, ...target })
    printResult(result, json, () => `Highlighted ${selector}`)
  }
}

// Why: the helper answers `{ [what]: boolean, origin }`; printing the object showed `[object Object]`.
function readElementState(result: unknown, what: string): unknown {
  const state = typeof result === 'object' && result ? Reflect.get(result, what) : undefined
  return typeof state === 'boolean' ? state : result
}
