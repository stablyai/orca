import type { AcpRequestPresentation } from '../../../acp/acp-dialects/acp-dialect'
import {
  acpFormElicitationPresentation,
  acpFormShowsEveryField
} from '../../../acp/requests/acp-form-elicitation'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { isCodexMcpToolApproval } from './codex-mcp-tool-approval'

/** Codex's own plugin-install request: accepting it claims the client already ran the install. */
function isCodexInstallRequest(params: unknown): boolean {
  return (
    readString(readRecord(readRecord(params)._meta), 'codex_approval_kind') === 'tool_suggestion'
  )
}

/** Names the server on a yes-or-no card, since the request is its, not Codex's. */
function withServerName(
  params: unknown,
  presentation: AcpRequestPresentation
): AcpRequestPresentation {
  const { body } = presentation
  const serverName = readString(readRecord(params), 'serverName')
  if (body.kind !== 'approval' || !serverName) {
    return presentation
  }
  const description = body.description ? `${serverName}: ${body.description}` : serverName
  return { ...presentation, body: { ...body, description } }
}

/** An MCP server's own form, on the card ACP forms use; null for a tool-call approval, an install request or a form Orca can't show. */
export function codexMcpFormPresentation(params: unknown): AcpRequestPresentation | null {
  if (isCodexMcpToolApproval(params) || isCodexInstallRequest(params)) {
    return null
  }
  let presentation: AcpRequestPresentation
  try {
    presentation = acpFormElicitationPresentation(params)
  } catch {
    return null
  }
  return acpFormShowsEveryField(params, presentation) ? withServerName(params, presentation) : null
}
