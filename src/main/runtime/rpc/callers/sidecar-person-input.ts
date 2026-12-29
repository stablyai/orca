import type { RpcRequest } from '../core'
import { getActiveRpcCaller } from './active-call'
import { isBrowserEngineSidecarLaunch } from './browser-engine-sidecar-launch'
import {
  DESKTOP_RPC_CALLER,
  isAgentRpcCaller,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from './rpc-caller-identity'

// Page input only: cookie, profile and every other sidecar call keeps the CLI caller.
const PAGE_INPUT_METHODS = new Set([
  'browser.keyboardInsertText',
  'browser.keypress',
  'browser.mouseClick',
  'browser.mouseDown',
  'browser.mouseMove',
  'browser.mouseUp',
  'browser.mouseWheel',
  'browser.type'
])

/** orcad's side: whether the call it forwards to its browser engine is a person's page input. */
export function isForwardedPersonInput(method: string): boolean {
  const caller = getActiveRpcCaller()
  return PAGE_INPUT_METHODS.has(method) && caller !== undefined && !isAgentRpcCaller(caller)
}

/** The engine's side: who a call on the local socket acts for. Only orcad's word for a person counts. */
export function localSocketRpcCaller({ method, params }: RpcRequest): RpcCallerIdentity {
  return isBrowserEngineSidecarLaunch() &&
    PAGE_INPUT_METHODS.has(method) &&
    typeof params === 'object' &&
    params !== null &&
    'personInput' in params &&
    params.personInput === true
    ? DESKTOP_RPC_CALLER
    : LOCAL_CLI_RPC_CALLER
}
