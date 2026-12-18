import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
import { readStdin } from '../../arguments/flag-or-stdin-payload'
import { getRequiredStringFlag } from '../../arguments/flags'
import type { CommandHandler } from '../../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../../dispatch/remote-selection-flag-rejection'
import { RuntimeClientError } from '../../runtime/connection/types'
import { printOrchestrationReceipt } from '../agent-view'
import { runBlindReview } from './blind-review'

export const BLIND_REVIEW_HANDLERS: Record<string, CommandHandler> = {
  'orchestration blind-review': async ({ flags, json }) => {
    rejectRemoteSelectionFlags(flags, 'blind review. Run the command on the intended host.')
    if (process.env.ORCA_CLI_CWD) {
      throw new RuntimeClientError(
        'invalid_environment',
        'This shell forwards Orca to another host. Run blind review directly on the host with the approved endpoint.'
      )
    }
    const result = await runBlindReview({
      model: getRequiredStringFlag(flags, 'model'),
      endpoint: process.env.ORCA_BLIND_REVIEW_URL,
      apiKey: process.env.ORCA_BLIND_REVIEW_API_KEY,
      input: await readStdin('blind review packet', 1024 * 1024)
    })
    printOrchestrationReceipt(
      { id: 'local', ok: true, result, _meta: { runtimeId: 'local' } },
      { flags, json },
      ({ model, inputSha256, report }) =>
        `model=${model} inputSha256=${inputSha256}\n${escapeTerminalControlCharacters(report)}`
    )
  }
}
