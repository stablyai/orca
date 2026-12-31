import type { CommandHandler } from '../dispatch/dispatch'
import { getFlagOrStdinPayload } from '../arguments/flag-or-stdin-payload'
import { resolveRepoPathArgument } from '../projects/repo-path-arguments'
import { printBrowserResult } from './browser-result-output'
import {
  getOptionalMouseButtonFlag,
  getOptionalNumberFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentStringFlag,
  getRequiredFiniteNumber,
  getRequiredStringFlag,
  getRequiredStringFlagAllowingEmpty
} from '../arguments/flags'
import { getBrowserCommandTarget } from './browser-command-target'
import { readDragEnds } from './browser-older-host-replies'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { RuntimeClientError } from '../runtime/connection/types'
import { BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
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
        ? ((await client.call('status.get')).result.capabilities ?? [])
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
    printBrowserResult(result, json, () =>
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
    const result = await client.call('browser.check', {
      element,
      checked,
      ...target
    })
    printBrowserResult(result, json, (v) =>
      v.checked ? `Checked ${element}` : `Unchecked ${element}`
    )
  }

export const BROWSER_INTERACT_HANDLERS: Record<string, CommandHandler> = {
  click: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.click', { element, ...target })
    printBrowserResult(result, json, (v) => `Clicked ${v.clicked}`)
  },
  dblclick: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.dblclick', { element, ...target })
    printBrowserResult(result, json, () => `Double-clicked ${element}`)
  },
  fill: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const value = await getFlagOrStdinPayload(flags, 'value', { trimTrailingNewline: true })
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.fill', {
      element,
      value,
      ...target
    })
    printBrowserResult(result, json, (v) => `Filled ${v.filled}`)
  },
  type: async ({ flags, client, cwd, json }) => {
    const input = getRequiredStringFlag(flags, 'input')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.type', { input, ...target })
    printBrowserResult(result, json, () => 'Typed input')
  },
  select: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const value = getRequiredStringFlagAllowingEmpty(flags, 'value')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.select', {
      element,
      value,
      ...target
    })
    printBrowserResult(result, json, (v) => `Selected ${v.selected}`)
  },
  check: checkHandler(true),
  uncheck: checkHandler(false),
  focus: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.focus', { element, ...target })
    printBrowserResult(result, json, (v) => `Focused ${v.focused}`)
  },
  clear: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.clear', { element, ...target })
    printBrowserResult(result, json, (v) => `Cleared ${v.cleared}`)
  },
  'select-all': async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.selectAll', {
      element,
      ...target
    })
    printBrowserResult(result, json, (v) => `Selected all in ${v.selected}`)
  },
  keypress: async ({ flags, client, cwd, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.keypress', {
      key,
      ...target
    })
    printBrowserResult(result, json, (v) => `Pressed ${v.pressed}`)
  },
  hover: async ({ flags, client, cwd, json }) => {
    const element = getRequiredElementTargetFlag(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.hover', { element, ...target })
    printBrowserResult(result, json, (v) => `Hovered ${v.hovered}`)
  },
  drag: async ({ flags, client, cwd, json }) => {
    const from = getRequiredStringFlag(flags, 'from')
    const to = getRequiredStringFlag(flags, 'to')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.drag', { from, to, ...target })
    printBrowserResult(result, json, (v) => {
      const ends = readDragEnds(v)
      return `Dragged ${ends.from} → ${ends.to}`
    })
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
    const result = await client.call('browser.upload', {
      element,
      files,
      ...target
    })
    printBrowserResult(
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
    printBrowserResult(result, json, () => `Scrolled ${element} into view`)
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
    printBrowserResult(result, json, (v) =>
      typeof v === 'string' ? v : JSON.stringify(v, null, 2)
    )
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
    printBrowserResult(result, json, (v) => String(readElementState(v, what)))
  },
  inserttext: async ({ flags, client, cwd, json }) => {
    const text = getRequiredStringFlag(flags, 'text')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.keyboardInsertText', { text, ...target })
    printBrowserResult(result, json, () => 'Text inserted')
  },
  'mouse click': async ({ flags, client, cwd, json }) => {
    const x = getRequiredFiniteNumber(flags, 'x')
    const y = getRequiredFiniteNumber(flags, 'y')
    const button = getOptionalMouseClickButtonFlag(flags)
    const runtimeCapabilities = (await client.call('status.get')).result.capabilities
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
    printBrowserResult(result, json, () => `Mouse ${button ?? 'left'} clicked at ${x},${y}`)
  },
  'mouse move': async ({ flags, client, cwd, json }) => {
    const x = getRequiredFiniteNumber(flags, 'x')
    const y = getRequiredFiniteNumber(flags, 'y')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.mouseMove', { x, y, ...target })
    printBrowserResult(result, json, () => `Mouse moved to ${x},${y}`)
  },
  'mouse down': mouseButtonHandler('browser.mouseDown', 'pressed'),
  'mouse up': mouseButtonHandler('browser.mouseUp', 'released'),
  'mouse wheel': async ({ flags, client, cwd, json }) => {
    const dy = getRequiredFiniteNumber(flags, 'dy')
    const dx = getOptionalNumberFlag(flags, 'dx')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.mouseWheel', { dy, dx, ...target })
    printBrowserResult(
      result,
      json,
      () => `Mouse wheel scrolled dy=${dy}${dx != null ? ` dx=${dx}` : ''}`
    )
  },
  find: async ({ flags, client, cwd, json }) => {
    const locator = getRequiredStringFlag(flags, 'locator')
    const value = getRequiredStringFlag(flags, 'value')
    const action = getRequiredStringFlag(flags, 'action')
    const text = getOptionalStringFlagAllowingEmpty(flags, 'text')
    const name = getPresentStringFlag(flags, 'name')
    if (name !== undefined && locator !== 'role') {
      throw new RuntimeClientError('invalid_argument', '--name goes with --locator role.')
    }
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.find', {
      locator,
      // An older host finds no such role; a separate field it would drop and act on the first match.
      value: name === undefined ? value : `${value} "${name}"`,
      action,
      text,
      ...target
    })
    // Effects print under the result, so the JSON body leaves them out.
    printBrowserResult(result, json, (v) =>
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
    printBrowserResult(result, json, () => `Downloaded to ${path}`)
  },
  highlight: async ({ flags, client, cwd, json }) => {
    const selector = getRequiredStringFlag(flags, 'selector')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.highlight', { selector, ...target })
    printBrowserResult(result, json, () => `Highlighted ${selector}`)
  }
}

// Why: the helper answers `{ [what]: boolean, origin }`; printing the object showed `[object Object]`.
function readElementState(result: unknown, what: string): unknown {
  const state = typeof result === 'object' && result ? Reflect.get(result, what) : undefined
  return typeof state === 'boolean' ? state : result
}
