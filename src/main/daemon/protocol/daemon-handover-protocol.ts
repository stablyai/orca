import type { RustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'

export type ExportHandoverStateRequest = {
  id: string
  type: 'exportHandoverState'
}

export type ExportHandoverStateResult =
  | {
      ok: true
      bundlePath: string
      exportedCount: number
      rustHostEndpoint: RustPtyHostEndpoint
    }
  | {
      ok: false
      reason: string
    }

export type AbortHandoverStateRequest = {
  id: string
  type: 'abortHandoverState'
}

export type ImportHandoverStateRequest = {
  id: string
  type: 'importHandoverState'
  payload: {
    bundlePath: string
    rustHostEndpoint: RustPtyHostEndpoint
  }
}

export type ImportHandoverStateResult = {
  ok: true
  importedCount: number
}

export type CompleteHandoverRetirementRequest = {
  id: string
  type: 'completeHandoverRetirement'
}

export type CompleteHandoverRetirementResult =
  | {
      retiring: true
      keptForChats?: false
    }
  | {
      retiring: false
      keptForChats: true
    }

export type RebindEndpointRequest = {
  id: string
  type: 'rebindEndpoint'
  payload: {
    socketPath: string
    tokenPath: string
    pidPath?: string
  }
}

export type DaemonHandoverRequest =
  | ExportHandoverStateRequest
  | AbortHandoverStateRequest
  | ImportHandoverStateRequest
  | CompleteHandoverRetirementRequest
  | RebindEndpointRequest
