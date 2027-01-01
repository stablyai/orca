import type { RpcRequest } from '../core'
import { getActiveRpcCaller } from './active-call'
import { isBrowserEngineSidecarLaunch } from './browser-engine-sidecar-launch'
import {
  DESKTOP_RPC_CALLER,
  isAgentRpcCaller,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity,
  UNCONFIRMED_AGENT_RPC_CALLER
} from './rpc-caller-identity'

// Page input and addresses only: cookie, profile and every other sidecar call keeps the CLI caller.
const PERSON_INPUT_METHODS = new Set([
  'browser.goto',
  'browser.keyboardInsertText',
  'browser.keypress',
  'browser.mouseClick',
  'browser.mouseDown',
  'browser.mouseMove',
  'browser.mouseUp',
  'browser.mouseWheel',
  'browser.type'
])

/** orcad's side: whether a person or an agent sent the call it forwards to its browser engine, if known. */
export function forwardedPersonInput(method: string): boolean | undefined {
  const caller = getActiveRpcCaller()
  return PERSON_INPUT_METHODS.has(method) && caller ? !isAgentRpcCaller(caller) : undefined
}

/** The engine's side: who a call on the local socket acts for. Only orcad's word for a person counts. */
export function localSocketRpcCaller({ method, params }: RpcRequest): RpcCallerIdentity {
  if (!isBrowserEngineSidecarLaunch() || !PERSON_INPUT_METHODS.has(method)) {
    return LOCAL_CLI_RPC_CALLER
  }
  const personInput =
    typeof params === 'object' && params !== null && 'personInput' in params
      ? params.personInput
      : undefined
  if (personInput === true) {
    return DESKTOP_RPC_CALLER
  }
  return personInput === false ? LOCAL_CLI_RPC_CALLER : UNCONFIRMED_AGENT_RPC_CALLER
}
