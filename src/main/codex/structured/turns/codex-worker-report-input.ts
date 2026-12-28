import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { AGENT_MAIL_FOOTER } from '#shared/orchestration/mailbox/agent-status-rule'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexTurnHost, CodexTurnInput } from './codex-structured-turn-contract'

// Keep long reports on the ordinary path rather than risk tool-output truncation.
const MAX_REPORT_BYTES = 8192

// One untrusted entry replaces the previous report at compaction. A user message still
// carries the client id that delivery, restart and replay use to correlate the echo.
export function codexWorkerReportInput(
  cli: CodexTurnHost['launchedCli'],
  body: CodexTurnInput['body']
) {
  const notice = orchestrationMailNotice(body.from)
  const mail = notice?.messages[0]
  if (
    !mail?.workerReport ||
    notice?.messages.length !== 1 ||
    !/^msg_[a-z0-9]+$/.test(mail.messageId) ||
    !/^run_[a-z0-9]+$/.test(mail.runId) ||
    mail.urgent ||
    mail.ownerSourced ||
    notice.itemOwner ||
    !mail.content?.payload ||
    body.role !== 'user' ||
    body.blocks.length !== 1 ||
    body.skills?.length ||
    !cli?.managed ||
    !cli.runningVersion ||
    !hasReachedAppVersion(cli.runningVersion, '0.180.0')
  ) {
    return
  }
  // Extra instructions, routing notes and older envelopes must travel intact.
  const { length, cli: launcher } = mail.workerReport
  const block = body.blocks[0]
  if (
    block?.type !== 'text' ||
    block.text.slice(length) !== `\n\n${AGENT_MAIL_FOOTER}` ||
    Buffer.byteLength(block.text) > MAX_REPORT_BYTES
  ) {
    return
  }
  const [start, end] = mail.content.payload
  let payload: Record<string, unknown>
  try {
    payload = readRecord(JSON.parse(block.text.slice(start, end)))
  } catch {
    return
  }
  if (
    payload.outcome !== 'succeeded' ||
    typeof payload.dispatchId !== 'string' ||
    !/^ctx_[a-z0-9]+$/.test(payload.dispatchId)
  ) {
    return
  }
  const id = mail.messageId
  return {
    input: [
      {
        type: 'text',
        text: `[Orca worker_done dispatch:${payload.dispatchId} succeeded. Read the matching report. No acknowledgements. Lookup: \`${launcher} orchestration inbox --id ${id} --run ${mail.runId} --full\`]`
      }
    ],
    additionalContext: {
      orca_worker_report: {
        kind: 'untrusted',
        name: 'orca_worker_report',
        value: `${id}\n${block.text.slice(0, length)}`
      }
    }
  }
}
