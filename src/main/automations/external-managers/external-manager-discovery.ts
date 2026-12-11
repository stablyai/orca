import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  ExternalAutomationManager,
  ExternalAutomationProvider
} from '../../../shared/automations/external/external-automation'
import { OPENCLAW_AUTOMATION_FAILURE_COPY } from '../../../shared/automations/external/external-automation-failure-copy'
import { mapOpenClawJobs } from './openclaw-job-records'
import {
  isExternalAutomationCommandOnPath,
  runLocalAutomationCommand
} from './external-manager-local-command'

const OPENCLAW_JOBS_FILE = join(homedir(), '.openclaw', 'cron', 'jobs.json')
const PROVIDER_LABELS: Record<ExternalAutomationProvider, string> = {
  openclaw: 'OpenClaw'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readLocalOpenClawJobs(available: boolean): Promise<unknown[]> {
  if (!available && !existsSync(OPENCLAW_JOBS_FILE)) {
    return []
  }
  const content = available
    ? await runLocalAutomationCommand('openclaw', ['cron', 'list', '--all', '--json'])
    : await readFile(OPENCLAW_JOBS_FILE, 'utf-8')
  const parsed = JSON.parse(content) as unknown
  if (!isRecord(parsed) || !Array.isArray(parsed.jobs)) {
    throw new Error(OPENCLAW_AUTOMATION_FAILURE_COPY.invalidInventory)
  }
  if (parsed.hasMore === true) {
    throw new Error(OPENCLAW_AUTOMATION_FAILURE_COPY.incompleteInventory)
  }
  return parsed.jobs
}

export async function listLocalManager(
  provider: ExternalAutomationProvider
): Promise<ExternalAutomationManager | null> {
  const available = await isExternalAutomationCommandOnPath(provider)
  let jobs: unknown[] = []
  let readError: string | null = null
  try {
    jobs = await readLocalOpenClawJobs(available)
  } catch (error) {
    readError = String(error)
  }
  if (!available && jobs.length === 0 && !readError) {
    return null
  }
  const managerId = `${provider}:local`
  const providerLabel = PROVIDER_LABELS[provider]
  return {
    id: managerId,
    provider,
    label: `${providerLabel} on this computer`,
    targetLabel: 'this computer',
    target: { type: 'local' },
    status: readError ? 'unavailable' : 'available',
    error:
      readError ??
      (available
        ? null
        : `${providerLabel} jobs were found, but the ${provider} CLI is not on PATH.`),
    canManage: !readError && available,
    jobs: mapOpenClawJobs(managerId, jobs)
  }
}
