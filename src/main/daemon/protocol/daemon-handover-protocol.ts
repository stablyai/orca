import type { RustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'

export type CanImportHandoverRequest = {
  id: string
  type: 'canImportHandover'
}

export type CanImportHandoverResult =
  | { ok: true }
  | {
      ok: false
      reason:
        | 'private_host_active'
        | 'handover_export_in_progress'
        | 'handover_import_in_progress'
        | 'spawns_in_flight'
    }

export type ExportHandoverStateRequest = {
  id: string
  type: 'exportHandoverState'
  payload?: { targetProtocolVersion: number }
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
  failedCount?: number
}

export type CompleteHandoverRetirementResult =
  | { retiring: true }
  | { retiring: false; retainedForChats: true }

export type CompleteHandoverRetirementRequest = {
  id: string
  type: 'completeHandoverRetirement'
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
  | CanImportHandoverRequest
  | ExportHandoverStateRequest
  | AbortHandoverStateRequest
  | ImportHandoverStateRequest
  | CompleteHandoverRetirementRequest
  | RebindEndpointRequest
