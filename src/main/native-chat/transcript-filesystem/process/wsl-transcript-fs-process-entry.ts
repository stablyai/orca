// Forked so a killed WSL UNC syscall cannot retain a libuv thread in Orca.
import {
  decodeStructuredValue,
  encodeStructuredValue
} from '../../../../shared/runtime/structured-json-codec'
import {
  WSL_TRANSCRIPT_FS_STRUCTURED_IPC_ENV,
  type WslTranscriptFsProcessError,
  type WslTranscriptFsProcessRequest,
  type WslTranscriptFsProcessResponse
} from './wsl-transcript-fs-process-protocol'
import { WslTranscriptFsProcessOperations } from './wsl-transcript-fs-process-operations'

const useStructuredJsonIpc = process.env[WSL_TRANSCRIPT_FS_STRUCTURED_IPC_ENV] === '1'
const operations = new WslTranscriptFsProcessOperations()

function serializeError(error: unknown): WslTranscriptFsProcessError {
  const value = error as NodeJS.ErrnoException | null
  return {
    name: value?.name ?? 'Error',
    message: value?.message ?? String(error),
    ...(typeof value?.code === 'string' ? { code: value.code } : {}),
    ...(typeof value?.errno === 'number' ? { errno: value.errno } : {}),
    ...(typeof value?.syscall === 'string' ? { syscall: value.syscall } : {}),
    ...(typeof value?.path === 'string' ? { path: value.path } : {})
  }
}

function respond(response: WslTranscriptFsProcessResponse): void {
  try {
    const wire = useStructuredJsonIpc ? encodeStructuredValue(response) : response
    // Consume async channel-send errors so teardown cannot crash the helper.
    process.send?.(wire, () => {})
  } catch {
    // Parent teardown closed the channel; disconnect exits.
  }
}

process.on('message', (raw: unknown) => {
  let request: WslTranscriptFsProcessRequest
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parent sends WslTranscriptFsProcessRequest payloads (optionally wrapped via encodeStructuredValue).
    request = (
      useStructuredJsonIpc ? decodeStructuredValue(raw) : raw
    ) as WslTranscriptFsProcessRequest
  } catch {
    return
  }
  if (!request || typeof request !== 'object' || typeof request.id !== 'number') {
    return
  }
  void operations.execute(request).then(
    (value) => respond({ id: request.id, ok: true, value }),
    (error: unknown) => respond({ id: request.id, ok: false, error: serializeError(error) })
  )
})

process.on('disconnect', () => process.exit(0))
