import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultAgentHomeDir } from '../../../shared/app-profiles/app-profile-homes'
import type {
  ExternalAutomationManager,
  ExternalAutomationProvider
} from '../../../shared/automations/external/external-automation'
import { describeExternalManagerFailure } from './external-automation-manager-cache'
import { usesLocalOpenClawGateway } from './openclaw-gateway-ownership'
import { mapOpenClawJobs } from './openclaw-job-records'
import {
  isExternalAutomationCommandOnPath,
  readLocalAutomationJson
} from './external-manager-local-command'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const openClawJobsFile = (): string =>
  join(defaultAgentHomeDir('OPENCLAW_STATE_DIR', '.openclaw'), 'cron', 'jobs.json')
const PROVIDER_LABELS: Record<ExternalAutomationProvider, string> = {
  openclaw: 'OpenClaw'
}

type LocalOpenClawJobs = { jobs: unknown[]; error: string | null; canManage: boolean }

/** Null when OpenClaw uses another machine's gateway. */
async function listLocalGatewayJobs(signal: AbortSignal): Promise<LocalOpenClawJobs | null> {
  const [usesLocalGateway, inventory] = await Promise.allSettled([
    usesLocalOpenClawGateway(signal),
    readLocalAutomationJson('openclaw', ['cron', 'list', '--all', '--json'], signal)
  ])
  if (usesLocalGateway.status === 'rejected') {
    throw usesLocalGateway.reason
  }
  if (!usesLocalGateway.value) {
    return null
  }
  if (inventory.status === 'rejected') {
    throw inventory.reason
  }
  const { jobs, hasMore } = inventory.value
  if (!Array.isArray(jobs)) {
    throw new Error(describeExternalManagerFailure(null))
  }
  const partial = hasMore === true
  return {
    jobs,
    error: partial ? describeExternalManagerFailure(null) : null,
    canManage: !partial
  }
}

/** The local gateway's jobs; otherwise the retired jobs file, read-only. */
async function readLocalOpenClawJobs(
  available: boolean,
  signal: AbortSignal
): Promise<LocalOpenClawJobs> {
  let error: string | null = null
  if (available) {
    try {
      const live = await listLocalGatewayJobs(signal)
      if (live) {
        return live
      }
    } catch (cause) {
      signal.throwIfAborted()
      error = describeExternalManagerFailure(cause)
    }
  }
  try {
    if (!existsSync(openClawJobsFile())) {
      return { jobs: [], error, canManage: false }
    }
    const parsed: unknown = JSON.parse(await readFile(openClawJobsFile(), 'utf-8'))
    const jobs = isPlainRecord(parsed) && Array.isArray(parsed.jobs) ? parsed.jobs : []
    return { jobs, error, canManage: false }
  } catch (cause) {
    return { jobs: [], error: error ?? describeExternalManagerFailure(cause), canManage: false }
  }
}

export async function listLocalManager(
  provider: ExternalAutomationProvider,
  signal: AbortSignal
): Promise<ExternalAutomationManager | null> {
  const available = await isExternalAutomationCommandOnPath(provider, signal).catch(() => false)
  signal.throwIfAborted()
  const { jobs, error: readError, canManage } = await readLocalOpenClawJobs(available, signal)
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
    canManage,
    jobs: mapOpenClawJobs(managerId, jobs)
  }
}
