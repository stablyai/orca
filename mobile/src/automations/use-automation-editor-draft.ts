import { useEffect, useRef, useState } from 'react'
import type { MobileAutomation } from './automation-reply-schema'
import { automationDraftEdits, newAutomationDraft, type AutomationDraft } from './automation-draft'
import {
  keptTextStarts,
  replacesOtherText,
  textStarts,
  useTextStarts,
  type AutomationTextField
} from './automation-text-starts'
import { automationSetupKey, type AutomationTargets } from './automation-target-inventory'
import {
  discardAutomationEditorDraft,
  laySavedEdits,
  readAutomationEditorDraft,
  saveAutomationEditorDraft,
  watchAutomationEditorDraft
} from './automation-editor-draft-row'

/** Which part of the editor a detail row opens; none opens all of it. */
export type AutomationEditorSection = 'prompt' | 'where' | 'when'
export const SECTION_FIELDS: Record<AutomationEditorSection, readonly string[]> = {
  prompt: ['prompt'],
  where: ['setupId', 'workspaceMode', 'workspaceId', 'agentId', 'reuseSession'],
  when: ['rrule', 'timezone']
}

/** The untouched form: a new automation's, or `current`'s, on its project once those are read. */
export function untouchedAutomationForm(
  current: MobileAutomation | undefined,
  targets: AutomationTargets | null
): AutomationDraft {
  const form = newAutomationDraft(current)
  const setups = targets?.setups ?? []
  const ofRepo = setups.filter((entry) => entry.repoId === current?.projectId)
  const target =
    setups.find((entry) => automationSetupKey(entry) === form.setupId) ??
    (current
      ? !current.runContext && ofRepo.length === 1
        ? ofRepo[0]
        : undefined
      : setups.find((entry) => !entry.hostId.startsWith('runtime:')))
  return {
    ...form,
    setupId: target ? automationSetupKey(target) : form.setupId,
    workspaceMode: !current && target?.kind === 'folder' ? 'existing' : form.workspaceMode
  }
}

/** The editor's form, with the user's unsaved edits kept in a draft row and laid back over it on reopen. */
export function useAutomationEditorDraft(
  draftKey: string,
  untouched: () => AutomationDraft,
  initialDraft: AutomationDraft | undefined
) {
  const [opened] = useState(untouched)
  const original = useRef(opened)
  const [saved] = useState(() => (initialDraft ? null : readAutomationEditorDraft(draftKey)))
  const [draft, setDraft] = useState(() => initialDraft ?? { ...opened, ...saved })
  // Until the computer is read, `original` is what a list held: a start for new typing, never a newer one.
  const confirmed = useRef(false)
  const [starts, setStarts] = useTextStarts(
    draft,
    confirmed.current ? original.current : null,
    () => ({ ...textStarts(opened, opened, {}), ...keptTextStarts(draftKey, saved ?? {}) })
  )
  // The user's choices, even where one equals the form it was opened on.
  const chosen = useRef(new Set(Object.keys(saved ?? {})))

  useEffect(() => {
    return watchAutomationEditorDraft(
      draftKey,
      (edits) => {
        // Now: a save still due from before these edits clears them by the next render.
        const known = keptTextStarts(draftKey, edits)
        Object.keys(edits).forEach((field) => chosen.current.add(field))
        setDraft((form) => laySavedEdits(form, original.current, edits))
        setStarts((now) => ({ ...now, ...known }))
      },
      (edits, before) => {
        const known = keptTextStarts(draftKey, edits)
        // A choice equal to what the form opened on is no edit, so it is this editor's alone.
        const own = [...chosen.current].filter((field) => !(field in before))
        chosen.current = new Set([...own, ...Object.keys(edits)])
        setDraft({ ...original.current, ...edits })
        setStarts((now) => ({ ...now, ...known }))
      }
    )
  }, [draftKey])

  useEffect(() => {
    saveAutomationEditorDraft(draftKey, automationDraftEdits(original.current, draft), starts)
  }, [draft, draftKey])

  return {
    draft,
    setDraft,
    original,
    /** The form rebuilt from what the computer holds, with everything edited so far on top. */
    rebase: (form: AutomationDraft) => {
      const before = new Map(Object.entries(original.current))
      const kept = new Set(chosen.current)
      original.current = { ...form }
      confirmed.current = true
      setDraft((now) => {
        const edits = Object.entries(now).filter(
          ([field, value]) => kept.has(field) || value !== before.get(field)
        )
        return { ...form, ...Object.fromEntries(edits) }
      })
    },
    /** The saved text is no longer the one this edit started from, so a save would replace it unseen. */
    savedTextChanged: (field: AutomationTextField) =>
      replacesOtherText(field, draft, original.current, original.current, starts),
    useSavedText: (field: AutomationTextField) => {
      chosen.current.delete(field)
      setDraft((form) => ({ ...form, [field]: original.current[field] }))
    },
    /** Marks fields the user set, so `rebase` keeps them whatever they hold. */
    choose: (fields: readonly string[]) => fields.forEach((field) => chosen.current.add(field)),
    discard: () => discardAutomationEditorDraft(draftKey)
  }
}
