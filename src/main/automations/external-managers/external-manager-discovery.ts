import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  ExternalAutomationManager,
  ExternalAutomationProvider
} from '../../../shared/automations/external/external-automation'
import {
  isDefiniteOpenClawAnswer,
  OPENCLAW_AUTOMATION_FAILURE_COPY
} from '../../../shared/automations/external/external-automation-failure-copy'
import { describeExternalManagerFailure } from './external-automation-manager-cache'
import { isRemoteOpenClawGateway } from './openclaw-gateway-ownership'
import { mapOpenClawJobs } from './openclaw-job-records'
import {
  isExternalAutomationCommandOnPath,
  runLocalAutomationCommand
} from './external-manager-local-command'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

const OPENCLAW_JOBS_FILE = join(homedir(), '.openclaw', 'cron', 'jobs.json')
const PROVIDER_LABELS: Record<ExternalAutomationProvider, string> = {
  openclaw: 'OpenClaw'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type LocalOpenClawJobs = { jobs: unknown[]; error: string | null }

function parseOpenClawJobList(stdout: string): LocalOpenClawJobs {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    parsed = null
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.jobs)) {
    throw new Error(OPENCLAW_AUTOMATION_FAILURE_COPY.invalidInventory)
  }
  return {
    jobs: parsed.jobs,
    error: parsed.hasMore === true ? OPENCLAW_AUTOMATION_FAILURE_COPY.incompleteInventory : null
  }
}

async function listOpenClawGatewayJobs(): Promise<LocalOpenClawJobs> {
  const [status, list] = await Promise.allSettled([
    runLocalAutomationCommand('openclaw', ['status', '--json']),
    runLocalAutomationCommand('openclaw', ['cron', 'list', '--all', '--json'])
  ])
  if (status.status === 'fulfilled' && isRemoteOpenClawGateway(status.value)) {
    throw new Error(OPENCLAW_AUTOMATION_FAILURE_COPY.localGatewayRequired)
  }
  if (list.status === 'rejected') {
    throw list.reason
  }
  return parseOpenClawJobList(list.value)
}

/** The gateway's jobs; the retired jobs file only when the CLI is missing or cannot list them. */
async function readLocalOpenClawJobs(available: boolean): Promise<LocalOpenClawJobs> {
  let error: string | null = null
  if (available) {
    try {
      return await listOpenClawGatewayJobs()
    } catch (cause) {
      error = describeExternalManagerFailure(cause)
    }
  }
  try {
    if (!existsSync(OPENCLAW_JOBS_FILE)) {
      return { jobs: [], error }
    }
    const parsed: unknown = JSON.parse(await readFile(OPENCLAW_JOBS_FILE, 'utf-8'))
    return { jobs: isRecord(parsed) && Array.isArray(parsed.jobs) ? parsed.jobs : [], error }
  } catch (cause) {
    return { jobs: [], error: error ?? describeExternalManagerFailure(cause) }
  }
}

export async function listLocalManager(
  provider: ExternalAutomationProvider
): Promise<ExternalAutomationManager | null> {
  const available = await isExternalAutomationCommandOnPath(provider)
  const { jobs, error: readError } = await readLocalOpenClawJobs(available)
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
    // A failed read says nothing about the actions, which run on their own.
    canManage: available && !isDefiniteOpenClawAnswer(readError),
    jobs: mapOpenClawJobs(managerId, jobs)
  }
}
