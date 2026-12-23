import { QUIBO_FACTORY_PLUGIN_KEY } from '@/components/factory-page/quibo-factory-view'
import {
  planOrganisationSignOut,
  removeOrganisationEntry,
  saveOrganisationEntry,
  type OrganisationDraft,
  type OrganisationDraftProblem
} from '../../../../shared/quibo/organisation-entries'
import { withdrawForgottenSecrets } from './quibo-secrets-client'

export type SaveOrganisationResult =
  | { ok: true }
  | { ok: false; problem: OrganisationDraftProblem | 'unavailable' }
  | { ok: false; problem: 'refused'; reason: string }

/** Read again right before each write: another window may have changed the list. */
export async function readFactorySettingValues(): Promise<Record<string, unknown> | null> {
  const read = window.api?.plugins?.getSettings
  const snapshot = await read?.({ pluginKey: QUIBO_FACTORY_PLUGIN_KEY }).catch(() => null)
  return snapshot?.values ?? null
}

async function writeFactorySetting(
  key: string,
  value: string | null
): Promise<SaveOrganisationResult> {
  const write = window.api?.plugins?.setSetting
  if (!write) {
    return { ok: false, problem: 'unavailable' }
  }
  try {
    const result = await write({ pluginKey: QUIBO_FACTORY_PLUGIN_KEY, key, value })
    return result.ok ? { ok: true } : { ok: false, problem: 'refused', reason: result.error }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, problem: 'refused', reason }
  }
}

const writeOrganisations = (value: string): Promise<SaveOrganisationResult> =>
  writeFactorySetting('organisations', value)

/** All three fields go in one write, so a half-filled organisation is never saved. */
export async function saveOrganisation(
  draft: OrganisationDraft,
  replaces?: string
): Promise<SaveOrganisationResult> {
  const values = await readFactorySettingValues()
  if (!values) {
    return { ok: false, problem: 'unavailable' }
  }
  const saved = { organisations: values.organisations, engineUrl: values.engineUrl }
  const next = saveOrganisationEntry(saved, draft, replaces)
  return 'problem' in next ? { ok: false, problem: next.problem } : writeOrganisations(next.value)
}

export async function removeOrganisation(name: string): Promise<SaveOrganisationResult> {
  const values = await readFactorySettingValues()
  const next = values && removeOrganisationEntry(values.organisations, name)
  if (next === null) {
    return { ok: false, problem: 'unavailable' }
  }
  const result = await writeOrganisations(next)
  if (result.ok) {
    await withdrawForgottenSecrets()
  }
  return result
}

/** `unavailable` when this computer has it no longer, or its list cannot be read. */
export async function signOutOfOrganisation(organisation: {
  name: string
  engineUrl: string
}): Promise<SaveOrganisationResult> {
  const values = await readFactorySettingValues()
  const plan =
    values &&
    planOrganisationSignOut(
      { organisations: values.organisations, engineUrl: values.engineUrl },
      organisation
    )
  if (!plan) {
    return { ok: false, problem: 'unavailable' }
  }
  for (const { key, value } of plan.writes) {
    const result = await writeFactorySetting(key, value)
    if (!result.ok) {
      return result
    }
  }
  return { ok: true }
}
