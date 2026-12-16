import {
  CUSTOM_ACP_AGENT_ICON_MAX_BYTES,
  CUSTOM_ACP_AGENT_ICON_MIME_TYPES,
  CUSTOM_ACP_AGENT_ICON_PICK_FAILURE_COPY,
  type CustomAcpAgentIconPickFailureCode,
  type CustomAcpAgentIconPickResult
} from '../../../../../shared/agent-launch/catalog/custom-acp-agent-icon'

function failure(errorCode: CustomAcpAgentIconPickFailureCode): CustomAcpAgentIconPickResult {
  return { ok: false, error: CUSTOM_ACP_AGENT_ICON_PICK_FAILURE_COPY[errorCode], errorCode }
}

/** A picked file as an agent icon, under the desktop picker's rules: its type by extension, its
 *  size as read. */
export async function agentIconFromFile(
  file: Pick<File, 'name' | 'size' | 'arrayBuffer'>
): Promise<CustomAcpAgentIconPickResult> {
  const dot = file.name.lastIndexOf('.')
  const mimeType =
    dot === -1 ? undefined : CUSTOM_ACP_AGENT_ICON_MIME_TYPES[file.name.slice(dot).toLowerCase()]
  if (!mimeType) {
    return failure('unsupported')
  }
  if (file.size > CUSTOM_ACP_AGENT_ICON_MAX_BYTES) {
    return failure('tooLarge')
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.byteLength > CUSTOM_ACP_AGENT_ICON_MAX_BYTES) {
    return failure('tooLarge')
  }
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return { dataUrl: `data:${mimeType};base64,${btoa(binary)}`, fileName: file.name }
}

/** The extensions the picker offers, as an `accept` list. */
export const AGENT_ICON_ACCEPT = Object.keys(CUSTOM_ACP_AGENT_ICON_MIME_TYPES).join(',')
