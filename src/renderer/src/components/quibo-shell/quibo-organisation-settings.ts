import { QUIBO_FACTORY_PLUGIN_KEY } from '@/components/factory-page/quibo-factory-view'
import {
  removeOrganisationEntry,
  saveOrganisationEntry,
  type OrganisationDraft,
  type OrganisationDraftProblem
} from '../../../../shared/quibo/organisation-entries'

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

async function writeOrganisations(value: string): Promise<SaveOrganisationResult> {
  const write = window.api?.plugins?.setSetting
  if (!write) {
    return { ok: false, problem: 'unavailable' }
  }
  try {
    const result = await write({ pluginKey: QUIBO_FACTORY_PLUGIN_KEY, key: 'organisations', value })
    return result.ok ? { ok: true } : { ok: false, problem: 'refused', reason: result.error }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, problem: 'refused', reason }
  }
}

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
  return next === null ? { ok: false, problem: 'unavailable' } : writeOrganisations(next)
}
