import type {
  ComputerActionMetadata,
  ComputerProviderCapabilities
} from '#shared/computer/computer-use-runtime-types'
import { optionalNumberParam, optionalStringParam } from '../desktop-script-provider-params'
import { RuntimeClientError } from '../../runtime-client-error'
import type {
  BridgeElement,
  BridgeRequest,
  BridgeSnapshot,
  NativeActionMethod
} from '../desktop-script-provider-types'

export function bridgeTool(method: NativeActionMethod): string {
  return {
    click: 'click',
    performSecondaryAction: 'perform_secondary_action',
    scroll: 'scroll',
    drag: 'drag',
    typeText: 'type_text',
    pressKey: 'press_key',
    hotkey: 'hotkey',
    pasteText: 'paste_text',
    setValue: 'set_value'
  }[method]
}

export function actionCapabilityKey(
  method: NativeActionMethod
): keyof ComputerProviderCapabilities['supports']['actions'] {
  const keys = {
    click: 'click',
    performSecondaryAction: 'performAction',
    scroll: 'scroll',
    drag: 'drag',
    typeText: 'typeText',
    pressKey: 'pressKey',
    hotkey: 'hotkey',
    pasteText: 'pasteText',
    setValue: 'setValue'
  } satisfies Record<NativeActionMethod, keyof ComputerProviderCapabilities['supports']['actions']>
  return keys[method]
}

function desktopActionMetadata(
  method: NativeActionMethod,
  targetWindowId: number | null,
  targetWindowIndex: number | null
): ComputerActionMetadata {
  const path =
    method === 'pasteText'
      ? ('clipboard' as const)
      : method === 'setValue' || method === 'performSecondaryAction'
        ? ('accessibility' as const)
        : ('synthetic' as const)
  return {
    path,
    actionName:
      method === 'hotkey'
        ? 'hotkey'
        : method === 'pasteText'
          ? 'paste'
          : method === 'setValue'
            ? 'setValue'
            : method === 'performSecondaryAction'
              ? 'performSecondaryAction'
              : method === 'typeText'
                ? 'typeText'
                : method === 'pressKey'
                  ? 'pressKey'
                  : null,
    fallbackReason: null,
    targetWindowId,
    targetWindowIndex,
    verification:
      method === 'hotkey' || method === 'pasteText'
        ? {
            state: 'unverified' as const,
            reason:
              method === 'pasteText' ? ('clipboard_paste' as const) : ('synthetic_input' as const)
          }
        : undefined
  }
}

export function desktopActionWindowTarget(
  explicitWindowId: number | undefined,
  explicitWindowIndex: number | undefined,
  current: BridgeSnapshot | null
): Pick<BridgeRequest, 'windowId' | 'windowIndex'> {
  if (explicitWindowId !== undefined) {
    return { windowId: explicitWindowId }
  }
  if (explicitWindowIndex !== undefined) {
    return { windowIndex: explicitWindowIndex }
  }
  if (current?.windowId !== null && current?.windowId !== undefined) {
    return { windowId: current.windowId }
  }
  if (current?.windowIndex !== null && current?.windowIndex !== undefined) {
    return { windowIndex: current.windowIndex }
  }
  return {}
}

export function desktopActionMetadataFromResponse(
  action: ComputerActionMetadata | undefined,
  method: NativeActionMethod,
  targetWindowId: number | null,
  targetWindowIndex: number | null
): ComputerActionMetadata {
  return action
    ? {
        ...action,
        targetWindowId: action.targetWindowId ?? targetWindowId,
        targetWindowIndex: action.targetWindowIndex ?? targetWindowIndex
      }
    : desktopActionMetadata(method, targetWindowId, targetWindowIndex)
}

export function verifyDesktopAction(
  action: ComputerActionMetadata,
  method: NativeActionMethod,
  params: Record<string, unknown>,
  rawAction: ComputerActionMetadata | undefined,
  snapshot: BridgeSnapshot | undefined,
  targetElement: BridgeElement | undefined
): ComputerActionMetadata {
  if (rawAction?.verification) {
    return action
  }
  if (method === 'typeText' || method === 'pressKey' || method === 'hotkey') {
    return {
      ...action,
      verification: { state: 'unverified', reason: 'synthetic_input' }
    }
  }
  if (method === 'pasteText') {
    return {
      ...action,
      verification: { state: 'unverified', reason: 'clipboard_paste' }
    }
  }
  if (method !== 'setValue') {
    return action
  }
  const expected = optionalStringParam(params, 'value')
  const elementIndex = optionalNumberParam(params, 'elementIndex')
  if (expected === undefined || elementIndex === undefined) {
    return action
  }
  const refreshed = refreshedElement(snapshot, targetElement, elementIndex)
  const actual = refreshed?.value
  if (!refreshed || actual === undefined || readbackCannotDecide(actual, expected)) {
    return {
      ...action,
      verification: {
        state: 'unverified',
        reason: actual === undefined ? 'provider_unavailable' : 'readback_unsupported'
      }
    }
  }
  if (actual === expected || rangeValueMatches(refreshed, actual, expected)) {
    return { ...action, verification: { state: 'verified', property: 'value' } }
  }
  return {
    ...action,
    verification: { state: 'unverified', reason: 'value_mismatch', actualPreview: actual }
  }
}

// Why: runtime.ps1 and runtime.py show secure fields as "[redacted]" and cut values past 500
// characters (UTF-16 units / code points) to a prefix plus "...", which can't prove or disprove the write.
const PROVIDER_VALUE_TEXT_LIMIT = 500

function readbackCannotDecide(actual: string, expected: string): boolean {
  if (actual === '[redacted]') {
    return true
  }
  const shown = actual.endsWith('...') ? actual.slice(0, -3) : undefined
  return (
    shown !== undefined &&
    shown.length >= PROVIDER_VALUE_TEXT_LIMIT &&
    shown.length < expected.length &&
    expected.startsWith(shown)
  )
}

// AT-SPI range roles and their UIA ControlType equivalents; text fields keep exact string equality.
const RANGE_CONTROL_TYPES = new Set([
  'dial',
  'level bar',
  'levelbar',
  'progress bar',
  'progressbar',
  'scroll bar',
  'scrollbar',
  'slider',
  'spin button',
  'spinbutton',
  'spinner'
])
const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

function parseDecimalNumber(value: string): number | null {
  const trimmed = value.trim()
  if (!DECIMAL_NUMBER.test(trimmed)) {
    return null
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

// Why: Linux AT-SPI Value reads back gdouble via str(float) ("50" -> "50.0", float32 0.1 -> "0.10000000149011612");
// match Windows' Test-OrcaRangeValueMatches tolerance so snapped neighbours still fail.
function rangeValueMatches(element: BridgeElement, actual: string, expected: string): boolean {
  const controlType = (element.controlType ?? '').trim().toLowerCase()
  if (!RANGE_CONTROL_TYPES.has(controlType.replace(/^controltype\./, ''))) {
    return false
  }
  const actualNumber = parseDecimalNumber(actual)
  const expectedNumber = parseDecimalNumber(expected)
  if (actualNumber === null || expectedNumber === null) {
    return false
  }
  return (
    Math.abs(actualNumber - expectedNumber) <=
    Math.min(1e-6 * Math.max(1, Math.abs(expectedNumber)), 1e-3)
  )
}

function refreshedElement(
  snapshot: BridgeSnapshot | undefined,
  targetElement: BridgeElement | undefined,
  fallbackIndex: number
): BridgeElement | undefined {
  const elements = snapshot?.elements ?? []
  // Re-renders can reassign element indexes; prefer stable provider identity.
  const identityMatch = targetElement
    ? elements.find((element) => sameElementIdentity(element, targetElement))
    : undefined
  return identityMatch ?? elements.find((element) => element.index === fallbackIndex)
}

function sameElementIdentity(left: BridgeElement, right: BridgeElement): boolean {
  if (left.runtimeId !== undefined && right.runtimeId !== undefined) {
    return stableIdentityKey(left.runtimeId) === stableIdentityKey(right.runtimeId)
  }
  if (left.automationId && right.automationId) {
    return left.automationId === right.automationId
  }
  return false
}

function stableIdentityKey(value: unknown): string {
  return JSON.stringify(value) ?? String(value)
}

export function cacheParamsForActionResult(
  params: Record<string, unknown>,
  action: ComputerActionMetadata
): Record<string, unknown> {
  if (!isWindowChangedAction(action)) {
    return params
  }
  const { windowId: _windowId, windowIndex: _windowIndex, ...withoutStaleWindowTarget } = params
  return withoutStaleWindowTarget
}

export function isWindowChangedAction(action: ComputerActionMetadata): boolean {
  return (
    action.verification?.state === 'unverified' && action.verification.reason === 'window_changed'
  )
}

export function elementParam(
  snapshot: BridgeSnapshot | null,
  index: number | undefined
): BridgeElement | undefined {
  if (index === undefined) {
    return undefined
  }
  const element = snapshot?.elements?.find((candidate) => candidate.index === index)
  if (!element) {
    throw new RuntimeClientError(
      'element_not_found',
      `element ${index} is not in the current cached snapshot; run get-app-state again and use a fresh element index`
    )
  }
  return element
}

/** Replay observations only: a lost reply can follow an already-completed input action. */
const OBSERVATION_TOOLS = new Set(['handshake', 'list_apps', 'list_windows', 'get_app_state'])

export function isReplayableTool(tool: string): boolean {
  return OBSERVATION_TOOLS.has(tool)
}
