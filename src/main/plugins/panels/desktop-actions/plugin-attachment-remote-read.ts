// The store read of a paired server, as chat previews read it: every range pinned to the server's
// runtime, so a re-pair cannot move later ranges to another host.
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  environmentCall,
  resolveAttachmentEnvironmentId
} from '../../../ipc/agent-attachments/agent-session-attachment-environment-call'
import type { AttachmentRangeRead } from './plugin-attachment-open'

const hostStatusSchema = lazyZodSchema(() =>
  z.object({ runtimeId: z.string().min(1), capabilities: z.array(z.string()).optional() })
)

export async function pairedServerAttachmentReader(
  userDataPath: string,
  selector: string,
  signal?: AbortSignal
): Promise<AttachmentRangeRead> {
  const environmentId = await resolveAttachmentEnvironmentId(userDataPath, selector)
  const status = hostStatusSchema.parse(
    await environmentCall({ userDataPath, environmentId, signal })('status.get', undefined)
  )
  if (!status.capabilities?.includes(AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY)) {
    throw new Error('this server runs an Orca too old to send whole files')
  }
  const call = environmentCall({
    userDataPath,
    environmentId,
    signal,
    expectedEnvironmentRuntimeId: status.runtimeId
  })
  return (request) => call('agentSessionAttachment.readTextChunk', request)
}
