import { useEffect, useRef, useState } from 'react'
import type {
  HookSettingsChange,
  RepoHookSettings
} from '#shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '#shared/repository/repo-types'
import { applyHookSettingsChange } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import type { HookSettingsPolicyDraft, LocalHookName } from './repository-hook-settings-draft'

/** Saves what was edited and not confirmed as saved; false when that failed. */
export type UpdateHookSettings = (change: HookSettingsChange) => Promise<boolean>

export type ScriptSaveStatus = 'saving' | 'saved'

type Field = 'setupScript' | 'archiveScript' | keyof HookSettingsPolicyDraft
/** One field's edit, held until the save that carried it is confirmed. Typing the same text again is a new edit. */
type FieldEdit = { value: string; state: 'typed' | 'saving' | 'failed' }
type FieldEdits = Partial<Record<Field, FieldEdit>>
type FieldValues = Partial<Record<Field, string>>

const SCRIPT_FIELDS = { setup: 'setupScript', archive: 'archiveScript' } as const
const AUTOSAVE_DELAY_MS = 700
const SAVED_SHOWN_MS = 1500

function isScript(field: Field): boolean {
  return field === SCRIPT_FIELDS.setup || field === SCRIPT_FIELDS.archive
}

function entriesOf(edits: FieldEdits): [Field, FieldEdit][] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `edit` below adds keys, all of them fields.
  return Object.entries(edits) as [Field, FieldEdit][]
}

function changeOf(edits: [Field, FieldEdit][]): HookSettingsChange {
  return Object.fromEntries(edits.map(([field, { value }]) => [field, value]))
}

/** The stored hook settings with this page's unconfirmed edits on top. */
export function useRepositoryHookSettingsDraft({
  repo,
  onUpdateHookSettings,
  onSaveFailed
}: {
  repo: Pick<Repo, 'hookSettings'>
  onUpdateHookSettings: UpdateHookSettings
  onSaveFailed?: () => void
}): {
  hookSettingsDraft: RepoHookSettings
  scriptSaveStatus: Partial<Record<LocalHookName, ScriptSaveStatus>>
  updateScriptDraft: (hookName: LocalHookName, nextScript: string) => void
  commitScriptDraft: () => void
  updateHookSettingsPolicyDraft: (updates: HookSettingsPolicyDraft) => void
} {
  const [edits, setEdits] = useState<FieldEdits>({})
  // A blur can save what the same event typed, before a render.
  const latest = useRef(edits)
  const lastSave = useRef<Promise<boolean> | null>(null)
  const unreportedFailure = useRef(false)
  const autosave = useRef<number | undefined>(undefined)
  const [justSaved, setJustSaved] = useState<readonly Field[]>([])
  useEffect(() => {
    if (justSaved.length === 0) {
      return
    }
    const timer = window.setTimeout(() => setJustSaved([]), SAVED_SHOWN_MS)
    return () => window.clearTimeout(timer)
  }, [justSaved])

  const setLatest = (next: FieldEdits): void => {
    latest.current = next
    setEdits(next)
  }
  const edit = (field: Field, value: string): void => {
    setLatest({ ...latest.current, [field]: { value, state: 'typed' } })
  }

  const settle = (sent: [Field, FieldEdit][], saved: boolean, isLast: boolean): void => {
    const next = { ...latest.current }
    // An edit made since then has its own save.
    const current = sent.filter(([field, held]) => next[field] === held)
    for (const [field, held] of current) {
      // A failed choice goes back to what is stored; only typed text is worth keeping.
      if (saved || !isScript(field)) {
        delete next[field]
      } else {
        next[field] = { ...held, state: 'failed' }
      }
    }
    setLatest(next)
    if (saved) {
      const scripts = current.map(([field]) => field).filter(isScript)
      setJustSaved((shown) => (scripts.length > 0 ? [...shown, ...scripts] : shown))
    } else if (current.length > 0) {
      unreportedFailure.current = true
    }
    // A blur and the click that caused it are two saves, but one failure to the owner.
    if (isLast && unreportedFailure.current) {
      unreportedFailure.current = false
      onSaveFailed?.()
    }
  }

  /** Each save carries only what no running save does, so what one confirms no other can undo. */
  const save = (): void => {
    window.clearTimeout(autosave.current)
    const sent = entriesOf(latest.current)
      .filter(([, { state }]) => state !== 'saving')
      .map(([field, { value }]): [Field, FieldEdit] => [field, { value, state: 'saving' }])
    if (sent.length === 0) {
      return
    }
    setLatest({ ...latest.current, ...Object.fromEntries(sent) })
    const saving = onUpdateHookSettings(changeOf(sent)).catch(() => false)
    lastSave.current = saving
    void saving.then((saved) => settle(sent, saved, lastSave.current === saving))
  }

  // A failed save can still have reached the host; its script must not go over a newer one later.
  const { setup, archive } = repo.hookSettings?.scripts ?? {}
  useEffect(() => {
    const stored: FieldValues = { setupScript: setup, archiveScript: archive }
    const landed = entriesOf(edits).filter(
      ([field, { value, state }]) => state === 'failed' && stored[field] === value
    )
    if (landed.length > 0) {
      const next = { ...latest.current }
      for (const [field, held] of landed) {
        if (next[field] === held) {
          delete next[field]
        }
      }
      latest.current = next
      setEdits(next)
    }
  }, [edits, setup, archive])

  const latestSave = useRef(save)
  useEffect(() => {
    latestSave.current = save
  })
  useSaveOnClose(save)

  const draft = applyHookSettingsChange(repo.hookSettings, changeOf(entriesOf(edits)))
  // By value, or a failed save would look like new typing and be tried again.
  useSaveBeforeWindowClose(JSON.stringify(draft), async () => {
    // The guard compares texts, so it misses one typed again meanwhile.
    do {
      save()
      await lastSave.current
    } while (Object.values(latest.current).some(({ state }) => state !== 'failed'))
  })

  const statusOf = (field: Field): ScriptSaveStatus | undefined => {
    const held = edits[field]
    if (held) {
      return held.state === 'failed' ? undefined : 'saving'
    }
    return justSaved.includes(field) ? 'saved' : undefined
  }
  return {
    hookSettingsDraft: draft,
    scriptSaveStatus: {
      setup: statusOf(SCRIPT_FIELDS.setup),
      archive: statusOf(SCRIPT_FIELDS.archive)
    },
    updateScriptDraft: (hookName, script) => {
      edit(SCRIPT_FIELDS[hookName], script)
      window.clearTimeout(autosave.current)
      // Coalesce typing bursts because repository persistence may cross SSH.
      autosave.current = window.setTimeout(() => latestSave.current(), AUTOSAVE_DELAY_MS)
    },
    commitScriptDraft: save,
    updateHookSettingsPolicyDraft: (updates) => {
      const choices: [Field, string | undefined][] = [
        ['setupRunPolicy', updates.setupRunPolicy],
        ['setupAgentStartupPolicy', updates.setupAgentStartupPolicy],
        ['commandSourcePolicy', updates.commandSourcePolicy]
      ]
      for (const [field, value] of choices) {
        if (value) {
          edit(field, value)
        }
      }
      save()
    }
  }
}
