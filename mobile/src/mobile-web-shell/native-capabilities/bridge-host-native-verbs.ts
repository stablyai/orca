import {
  canonicalExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  BridgeNativeVerbRefusedError,
  readShellRefusalCode
} from '../host-bridge/bridge-host-errors'
import {
  BRIDGE_NATIVE_VERB_REFUSAL_CODES,
  BRIDGE_NATIVE_VERBS,
  readBridgeNativeVerbCall,
  type BridgeNativeVerb
} from '../bridge/native-capabilities/bridge-native-verbs'

export type NativeVerbServerDeps = {
  granted: readonly string[]
  route?: () => { params?: Readonly<Record<string, string>> } | null
  serveVerb: (verb: BridgeNativeVerb, params: unknown) => Promise<unknown>
}

function routeChatAttachmentRuntimeHost(
  route: { params?: Readonly<Record<string, string>> } | null
): `runtime:${string}` | undefined | 'invalid' {
  const raw = route?.params?.executionHost
  if (raw === undefined || raw === '') {
    return undefined
  }
  const parsed = parseRoutableExecutionHostId(raw)
  if (!parsed) {
    return 'invalid'
  }
  if (parsed.kind !== 'runtime') {
    return undefined
  }
  const canonical = canonicalExecutionHostId(parsed.id)
  return canonical?.startsWith('runtime:') ? (canonical as `runtime:${string}`) : 'invalid'
}

function requestRuntimeExecutionHost(
  params: Readonly<Record<string, unknown>>
): `runtime:${string}` | undefined | 'invalid' {
  const raw = typeof params.executionHost === 'string' ? params.executionHost : undefined
  if (raw === undefined) {
    return undefined
  }
  const parsed = parseRoutableExecutionHostId(raw)
  if (parsed?.kind !== 'runtime') {
    return 'invalid'
  }
  const canonical = canonicalExecutionHostId(parsed.id)
  return canonical?.startsWith('runtime:') ? (canonical as `runtime:${string}`) : 'invalid'
}

// Serve and validate native methods on-device; the desktop client must never see them.
export function createNativeVerbServer(
  deps: NativeVerbServerDeps
): (id: string, method: string, params: unknown) => Promise<RpcResponse> {
  // Handler messages may contain data such as clipboard contents, so retain them only in device logs. Send a recognized code with a fixed message instead.
  async function serve(verb: BridgeNativeVerb, params: unknown): Promise<unknown> {
    try {
      return await deps.serveVerb(verb, params)
    } catch (error) {
      console.warn('[web-shell-bridge] a native verb failed on this device', { verb }, error)
      throw new BridgeNativeVerbRefusedError(
        readShellRefusalCode(error) ?? 'native_verb_failed',
        `${verb} could not be served on this device`
      )
    }
  }

  return async (id, method, params) => {
    const call = readBridgeNativeVerbCall({ method, granted: deps.granted, params })
    if (!call.ok) {
      throw new BridgeNativeVerbRefusedError(
        BRIDGE_NATIVE_VERB_REFUSAL_CODES[call.refusal],
        call.detail
      )
    }
    // Bind chat-attachment sharing to the exact attachment and execution host opened by the shell's preview route.
    let verbParams = call.params
    if (
      call.verb === 'native.file.share' &&
      typeof call.params === 'object' &&
      call.params !== null &&
      'attachmentPath' in call.params
    ) {
      const route = deps.route?.() ?? null
      const expectedHost = routeChatAttachmentRuntimeHost(route)
      const requestedHost = requestRuntimeExecutionHost(
        call.params as Readonly<Record<string, unknown>>
      )
      if (
        route?.params?.source !== 'chatAttachment' ||
        route.params.absolutePath !== call.params.attachmentPath ||
        expectedHost === 'invalid' ||
        requestedHost === 'invalid' ||
        requestedHost !== expectedHost
      ) {
        throw new BridgeNativeVerbRefusedError(
          BRIDGE_NATIVE_VERB_REFUSAL_CODES.ungranted,
          'native.file.share attachment target does not match the active chat attachment route'
        )
      }
      if (expectedHost !== undefined) {
        verbParams = { ...call.params, executionHost: expectedHost }
      }
    }
    const answered = await serve(call.verb, verbParams)
    // Validate the result before the page renders it; the verb table is an enforced contract.
    const result = BRIDGE_NATIVE_VERBS[call.verb].result.safeParse(answered)
    if (!result.success) {
      throw new BridgeNativeVerbRefusedError(
        'native_verb_result',
        `${call.verb} answered a result it does not declare`
      )
    }
    // Use the normal RpcResponse send path to enforce BRIDGE_MAX_REPLY_BYTES without truncation; local replies need no runtime _meta.
    return { id, ok: true, result: result.data }
  }
}
