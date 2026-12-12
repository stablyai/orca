import { existsSync } from 'node:fs'
import { defaultAgentHomeDir } from '../../../shared/app-profiles/app-profile-homes'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ExternalAutomationManager,
  ExternalAutomationProvider
} from '../../../shared/automations/external/external-automation'
import { mapOpenClawJobs } from './openclaw-job-records'
import { isExternalAutomationCommandOnPath } from './external-manager-local-command'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

const openClawJobsFile = (): string =>
  join(defaultAgentHomeDir('OPENCLAW_STATE_DIR', '.openclaw'), 'cron', 'jobs.json')
const PROVIDER_LABELS: Record<ExternalAutomationProvider, string> = {
  openclaw: 'OpenClaw'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readLocalOpenClawJobs(): Promise<unknown[]> {
  if (!existsSync(openClawJobsFile())) {
    return []
  }
  const content = await readFile(openClawJobsFile(), 'utf-8')
  const parsed = JSON.parse(content) as unknown
  return isRecord(parsed) && Array.isArray(parsed.jobs) ? parsed.jobs : []
}

export async function listLocalManager(
  provider: ExternalAutomationProvider
): Promise<ExternalAutomationManager | null> {
  const [availableResult, jobsResult] = await Promise.allSettled([
    isExternalAutomationCommandOnPath(provider),
    readLocalOpenClawJobs()
  ])
  const available = availableResult.status === 'fulfilled' && availableResult.value
  const jobs = jobsResult.status === 'fulfilled' ? jobsResult.value : []
  const readError = jobsResult.status === 'rejected' ? String(jobsResult.reason) : null
  if (!available && jobs.length === 0 && !readError) {
    return null
  }
  const managerId = `${provider}:local`
  const providerLabel = PROVIDER_LABELS[provider]
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return {
    id: managerId,
    provider,
    label: translate(
      'automations.externalManagers.onThisComputer',
      '{{providerLabel}} on this computer',
      { providerLabel }
    ),
    targetLabel: translate('components.native-chat.receipt.thisComputer', 'this computer'),
    target: { type: 'local' },
    status: readError ? 'unavailable' : 'available',
    error:
      readError ??
      (available
        ? null
        : translate(
            'automations.externalManagers.cliNotOnPath',
            '{{providerLabel}} jobs were found, but the {{provider}} CLI is not on PATH.',
            { providerLabel, provider }
          )),
    canManage: !readError && available,
    jobs: mapOpenClawJobs(managerId, jobs)
  }
}
