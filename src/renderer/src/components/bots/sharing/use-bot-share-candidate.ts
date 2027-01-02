import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotShareCandidateSummary } from '#shared/bots/sharing/bot-package'
import { type BotRef, botRefKey, useStableBotRef } from '@/lib/bot-hosts'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { prepareBotShare, settleBotShare, type BotShareSelection } from './bot-share-rpc'
import { applyTicks, recordTicks, type BotShareTicks } from './bot-share-ticks'

export type BotShareCandidateState = {
  candidate: BotShareCandidateSummary | null
  selection: BotShareSelection
  /** The setup note on screen; it starts as the one the bot was last published with. */
  note: string
  setNote: (note: string) => void
  /** The shown candidate was built from the picks on screen; false while a later pick builds, or
   *  after it failed, so Publish never sends a candidate for other picks. */
  committed: boolean
  /** Publish has not sent the note on screen or a changed pick yet. */
  hasUnpublishedEdits: () => boolean
  /** Publish sent the note on screen and every pick, so the dialog holds no unpublished edits. */
  markPublished: () => void
  building: boolean
  error: string | null
  /** Builds the candidate again with these picks; the shown one stays until the new one is ready.
   *  A pick lists the skills this dialog last listed; `fresh` (a publish retry) reads them again,
   *  with its note. Resolves to the new candidate, or null when the build failed or a later pick
   *  replaced it. */
  select: (
    change: Partial<BotShareSelection>,
    fresh?: { setupNote: string }
  ) => Promise<BotShareCandidateSummary | null>
  /** Builds again from the bot as it is now, after the owner fixed a source file. */
  rebuild: () => void
  /** Hands the unpublished edits to this bot's next Share dialog, which a paired computer's sign-in
   *  closes this one for. */
  keepEdits: () => void
}

type CandidateSource = 'last' | 'defaults' | 'local'

/** Only what the owner changed: `picks` for a bot without a live link, `ticks` to go onto what one
 *  with a link was last published with. */
type KeptEdits = { picks: BotShareSelection; ticks: BotShareTicks; note?: string }
// By bot, in memory only: a note not yet published never reaches the disk.
const keptEdits = new Map<string, KeptEdits>()

export function useBotShareCandidate(
  listed: BotRef,
  startFrom: CandidateSource
): BotShareCandidateState {
  const bot = useStableBotRef(listed)
  const botKey = botRefKey(bot)
  const [kept] = useState(() => keptEdits.get(botKey))
  useEffect(() => {
    keptEdits.delete(botKey)
  }, [botKey])
  const [built, setBuilt] = useState<{
    candidate: BotShareCandidateSummary
    selection: BotShareSelection
  } | null>(null)
  // Memory is off unless named; every other absent list shares all of that part.
  const [selection, setSelection] = useState<BotShareSelection>(kept?.picks ?? {})
  const [note, setNoteState] = useState(kept?.note ?? '')
  // A rebuild carries the note on screen, so its candidate digests as that publish would.
  const noteRef = useRef(note)
  const noteEdited = useRef(kept?.note !== undefined)
  // What the dialog opened with or last published, which an edit is measured against.
  const baseNote = useRef('')
  const baseSelection = useRef<BotShareSelection>({})
  const changedPicks = useRef<BotShareSelection>(kept?.picks ?? {})
  const ticks = useRef<BotShareTicks>(kept?.ticks ?? new Map())
  const [building, setBuilding] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  // This dialog's skill listing on the bot's host: kept for its picks, never shared with another.
  const [skillsSession] = useState(createNonSecureContextUuid)

  const setNote = useCallback((next: string) => {
    noteRef.current = next
    setNoteState(next)
  }, [])

  const build = useCallback(
    async (
      next: BotShareSelection,
      source: CandidateSource,
      setupNote?: string,
      reuseSkills = false
    ): Promise<BotShareCandidateSummary | null> => {
      const current = ++generation.current
      setBuilding(true)
      setError(null)
      let result = await settleBotShare(
        prepareBotShare(
          bot,
          next,
          source === 'last'
            ? { last: true, skillsSession }
            : {
                setupNote: setupNote ?? noteRef.current,
                skillsSession,
                ...(source === 'local' ? { localOnly: true } : {}),
                ...(reuseSkills ? { reuseSkills: true } : {})
              }
        )
      )
      if (generation.current !== current) {
        return null
      }
      let picked = next
      if (result.ok && result.value.last) {
        const { last, candidate } = result.value
        picked = applyTicks(last.selection, ticks.current, candidate.available)
        setSelection(picked)
        baseNote.current = last.setupNote
        baseSelection.current = last.selection
        if (!noteEdited.current) {
          setNote(last.setupNote)
        }
        if (ticks.current.size > 0) {
          // The host built the published picks alone; only a candidate with the changes may be shown.
          result = await settleBotShare(
            prepareBotShare(bot, picked, {
              setupNote: noteRef.current,
              skillsSession,
              reuseSkills: true
            })
          )
          if (generation.current !== current) {
            return null
          }
        }
      }
      setBuilding(false)
      if (!result.ok) {
        setError(result.error)
        return null
      }
      setBuilt({ candidate: result.value.candidate, selection: picked })
      return result.value.candidate
    },
    [bot, setNote, skillsSession]
  )

  const [begin, setBegin] = useState(startFrom)
  const [hasReadLink, setHasReadLink] = useState(startFrom !== 'local')
  if (!hasReadLink && startFrom !== 'local') {
    setHasReadLink(true)
    if (startFrom === 'last') {
      setBegin('last')
      setBuilt(null)
      setBuilding(true)
      setError(null)
    }
  }
  useEffect(() => {
    void build(changedPicks.current, begin)
    return () => {
      generation.current += 1
    }
  }, [build, begin])

  const source = startFrom === 'local' ? 'local' : 'defaults'
  const select = (
    change: Partial<BotShareSelection>,
    fresh?: { setupNote: string }
  ): Promise<BotShareCandidateSummary | null> => {
    const next = { ...selection, ...change }
    changedPicks.current = { ...changedPicks.current, ...change }
    if (built) {
      ticks.current = recordTicks(ticks.current, selection, next, built.candidate.available)
    }
    setSelection(next)
    return fresh ? build(next, source, fresh.setupNote) : build(next, source, undefined, true)
  }

  return {
    candidate: built?.candidate ?? null,
    selection,
    note,
    setNote: (next) => {
      noteEdited.current = true
      setNote(next)
    },
    committed:
      built !== null &&
      !building &&
      !error &&
      JSON.stringify(built.selection) === JSON.stringify(selection),
    hasUnpublishedEdits: () => {
      // A tick switched back stays recorded, so the picks themselves are compared once listed.
      const changed = built
        ? recordTicks(new Map(), baseSelection.current, selection, built.candidate.available)
        : ticks.current
      return note !== baseNote.current || changed.size > 0
    },
    markPublished: () => {
      baseNote.current = note
      baseSelection.current = selection
    },
    building,
    error,
    select,
    rebuild: () => void build(selection, !built && begin === 'last' ? 'last' : source),
    keepEdits: () => {
      if (noteEdited.current || ticks.current.size > 0) {
        keptEdits.set(botKey, {
          picks: changedPicks.current,
          ticks: ticks.current,
          ...(noteEdited.current ? { note: noteRef.current } : {})
        })
      }
    }
  }
}
