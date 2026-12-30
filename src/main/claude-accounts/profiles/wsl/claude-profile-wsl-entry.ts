import { text } from 'node:stream/consumers'
import { captureLoginShellEnvironment } from '../../../shell-environment/login-shell-environment'
import { watchShellProbeLeftovers } from '../../../shell-environment/shell-probe-leftover-watcher'
import { checkCopiedAddress } from '../setup/claude-profile-copied-address'
import { wslClaudeProfile } from './claude-profile-wsl-paths'
import { provisionWslClaudeAccountProfile } from './claude-profile-wsl-provision'
import { errorMessage } from '../../../../shared/errors/error-message'

// Runs inside a WSL distro on Orca's pinned Node: `<guest home> <distro> <account id>`.
async function main(): Promise<void> {
  const [userHome = '', distro = '', accountId = '', savedId = ''] = process.argv.slice(2)
  if (accountId === 'check:address') {
    const { dataRoot, profile } = wslClaudeProfile(userHome, distro, savedId)
    try {
      const defaults = JSON.parse(await text(process.stdin))
      const capture = async () => {
        const result = await captureLoginShellEnvironment({
          handOverLeftovers: watchShellProbeLeftovers
        })
        return result.status === 'captured' ? result.env : null
      }
      process.stdout.write(await checkCopiedAddress(profile, dataRoot, userHome, capture, defaults))
    } catch {
      process.stdout.write('retry')
    }
    return
  }
  const report = await provisionWslClaudeAccountProfile(userHome, distro, accountId)
  if (report.outcome !== 'prepared') {
    console.error(JSON.stringify(report))
    process.exitCode = 2
  } else if (report.warnings.length > 0) {
    process.stdout.write(JSON.stringify(report))
  }
}
void main().catch((error: unknown) => {
  console.error(errorMessage(error))
  process.exitCode = 1
})
