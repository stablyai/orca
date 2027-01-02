import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MobileAutomation } from './automation-reply-schema'
import { automationDraftEdits, newAutomationDraft, type AutomationDraft } from './automation-draft'
import {
  keptTextStarts,
  replacesOtherText,
  textStarts,
  useTextStarts,
  type AutomationTextField,
  type TextStarts
} from './automation-text-starts'
import { automationSetupKey, type AutomationTargets } from './automation-target-inventory'
import {
  discardAutomationEditorDraft,
  readAutomationEditorDraft,
  saveAutomationEditorDraft,
  untouchedEdits,
  watchAutomationEditorDraft
} from './automation-editor-draft-row'

/** Which part of the editor a detail row opens; none opens all of it. */
export type AutomationEditorSection = 'prompt' | 'where' | 'when'
/** The project and workspace are one choice. */
export const TARGET_FIELDS: readonly string[] = ['setupId', 'workspaceMode', 'workspaceId']
// Fields that Save trims before diffing, so surrounding whitespace alone isn't a local edit.
const TRIMMED_FIELDS: ReadonlySet<string> = new Set(['name', 'precheckCommand'])
export const SECTION_FIELDS: Record<AutomationEditorSection, readonly string[]> = {
  prompt: ['prompt'],
  where: [...TARGET_FIELDS, 'agentId', 'reuseSession'],
  when: ['rrule', 'timezone']
}

function sameTrimmedValue(field: string, left: unknown, right: unknown): boolean {
  return TRIMMED_FIELDS.has(field) && typeof left === 'string' && typeof right === 'string'
    ? left.trim() === right.trim()
    : left === right
}

function persistedDraftEdits(
  original: AutomationDraft,
  draft: AutomationDraft
): Partial<AutomationDraft> | null {
  const edits = automationDraftEdits(original, draft)
  if (!edits) {
    return null
  }
  const before = new Map(Object.entries(original))
  const kept = Object.entries(edits).filter(
    ([field, value]) => !sameTrimmedValue(field, value, before.get(field))
  )
  return kept.some(([key]) => key !== 'targetEdited' && key !== 'setupDecisionEdited')
    ? Object.fromEntries(kept)
    : null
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
  initialDraft: AutomationDraft | undefined,
  initialTextStarts?: TextStarts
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
    () => {
      const base = textStarts(opened, opened, {})
      if (!initialDraft) {
        return { ...base, ...keptTextStarts(draftKey, saved ?? {}) }
      }
      const kept = keptTextStarts(draftKey, automationDraftEdits(opened, initialDraft) ?? {})
      return {
        ...base,
        ...(kept.name !== undefined ? { name: kept.name } : {}),
        ...(kept.prompt !== undefined ? { prompt: kept.prompt } : {}),
        ...(initialTextStarts?.name !== undefined ? { name: initialTextStarts.name } : {}),
        ...(initialTextStarts?.prompt !== undefined ? { prompt: initialTextStarts.prompt } : {})
      }
    }
  )
  // The user's choices, even where one equals the form it was opened on.
  const chosen = useRef(new Set(Object.keys(saved ?? {})))
  // A save due from the drawing before one of these lays it on too, or it would remove the kept edits.
  const laid = useRef<{ change: (form: AutomationDraft) => AutomationDraft; starts: TextStarts }[]>(
    []
  )
  const [drawn, setDrawn] = useState(0)
  const lay = (change: (form: AutomationDraft) => AutomationDraft, known: TextStarts = {}) => {
    laid.current.push({ change, starts: known })
    setDrawn(laid.current.length)
    setDraft(change)
    setStarts((now) => ({ ...now, ...known }))
  }

  const withLaid = (form: AutomationDraft, count: number) =>
    laid.current.slice(count).reduce((now, { change }) => change(now), form)
  const shown = useRef({ draft, drawn })
  useLayoutEffect(() => {
    shown.current = { draft, drawn }
  }, [draft, drawn])

  useEffect(() => {
    const restore = (edits: Partial<AutomationDraft>) => {
      const before = original.current
      const now = withLaid(shown.current.draft, shown.current.drawn)
      Object.keys(edits).forEach((field) => chosen.current.add(field))
      lay(
        (form) => ({ ...form, ...untouchedEdits(form, before, edits) }),
        // Text typed meanwhile stays, and so does what it started from.
        keptTextStarts(draftKey, untouchedEdits(now, before, edits))
      )
    }
    // An earlier opening's read can land after this one was drawn and before it is watched.
    const landed = initialDraft ? null : readAutomationEditorDraft(draftKey)
    if (landed && landed !== saved) {
      restore(landed)
    }
    return watchAutomationEditorDraft(draftKey, restore, (edits, before) => {
      // A choice equal to what the form opened on is no edit, so it is this editor's alone.
      const own = [...chosen.current].filter((field) => !(field in before))
      chosen.current = new Set([...own, ...Object.keys(edits)])
      const theirs = { ...original.current, ...edits }
      lay(() => theirs, keptTextStarts(draftKey, edits))
    })
  }, [draftKey])

  useEffect(() => {
    const edits = persistedDraftEdits(original.current, withLaid(draft, drawn))
    const known = laid.current.slice(drawn).map((next) => next.starts)
    saveAutomationEditorDraft(draftKey, edits, Object.assign({}, starts, ...known))
  }, [draft, draftKey])

  return {
    draft,
    setDraft,
    original,
    /** The form rebuilt from what the computer holds, with everything edited so far on top. */
    rebase: (form: AutomationDraft) => {
      const before = new Map(Object.entries(original.current))
      const next = new Map(Object.entries(form))
      // Later ones drop a field put back to its saved value, or a save would undo the computer's change.
      const kept = new Set(confirmed.current ? [] : chosen.current)
      original.current = { ...form }
      confirmed.current = true
      lay((now) => {
        const isEdited = ([field, value]: [string, unknown]) => {
          const prev = before.get(field)
          if (kept.has(field) || !sameTrimmedValue(field, value, prev)) {
            return true
          }
          // Keep raw whitespace while the saved value itself didn't change, so a mid-word space survives a poll.
          return value !== prev && sameTrimmedValue(field, next.get(field), prev)
        }
        const fields = Object.entries(now)
        const keepsTarget = fields.some(
          (entry) => TARGET_FIELDS.includes(entry[0]) && isEdited(entry)
        )
        const edits = fields.filter(
          (entry) => isEdited(entry) || (keepsTarget && TARGET_FIELDS.includes(entry[0]))
        )
        return { ...form, ...Object.fromEntries(edits) }
      })
    },
    /** The saved text is no longer the one this edit started from, so a save would replace it unseen. */
    savedTextChanged: (field: AutomationTextField) =>
      replacesOtherText(field, draft, original.current, starts),
    useSavedText: (field: AutomationTextField) => {
      chosen.current.delete(field)
      setDraft((form) => ({ ...form, [field]: original.current[field] }))
    },
    /** Marks fields the user set, so the first `rebase` keeps them whatever they hold. */
    choose: (fields: readonly string[]) => fields.forEach((field) => chosen.current.add(field)),
    discard: () => discardAutomationEditorDraft(draftKey)
  }
}
