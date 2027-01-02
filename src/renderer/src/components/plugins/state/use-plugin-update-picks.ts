import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PluginListEntry } from '../list/plugin-list-entries'
import type { UpdateCandidate } from '../review/PluginUpdateCandidate'
import { needsOwnApproval } from '../review/plugin-update-choice'
import { loadUpdate, requiredNewerOrca } from './plugin-update-approval'

/** One update as its review needs it; a preview that can't be read becomes an error line. */
async function loadCandidate(
  entry: PluginListEntry,
  orcaVersionNow: () => string | null | undefined
): Promise<UpdateCandidate> {
  try {
    const { preview, installedManifest } = await loadUpdate(entry.pluginKey)
    return {
      entry,
      preview,
      error: false,
      needsOrca: requiredNewerOrca(preview, orcaVersionNow()),
      installedManifest
    }
  } catch (cause) {
    console.warn('[plugins] update preview failed:', cause)
    return { entry, preview: null, error: true, needsOrca: null, installedManifest: null }
  }
}

/** Loads the opened updates (null until all are read) and keeps which ones the user unticked. */
export function usePluginUpdatePicks({
  open,
  plugins,
  orcaVersion
}: {
  open: boolean
  plugins: readonly PluginListEntry[]
  orcaVersion: string | null | undefined
}): {
  candidates: UpdateCandidate[] | null
  skipped: ReadonlySet<string>
  setPicked: (pluginKey: string, checked: boolean) => void
} {
  const [candidates, setCandidates] = useState<UpdateCandidate[] | null>(null)
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set())
  const orcaVersionRef = useRef(orcaVersion)
  useLayoutEffect(() => {
    orcaVersionRef.current = orcaVersion
  })

  useEffect(() => {
    if (!open) {
      return
    }
    let stale = false
    void Promise.all(
      plugins.map((entry) => loadCandidate(entry, () => orcaVersionRef.current))
    ).then((next) => {
      if (!stale) {
        setCandidates(next)
        // Why unticked beside plain updates: those tick by default, and a grant needs a deliberate yes.
        if (next.some((candidate) => !needsOwnApproval(candidate))) {
          setSkipped(
            new Set(next.filter(needsOwnApproval).map((candidate) => candidate.entry.pluginKey))
          )
        }
      }
    })
    return () => {
      stale = true
    }
  }, [open, plugins])

  const setPicked = (pluginKey: string, checked: boolean): void =>
    setSkipped((current) => {
      const next = new Set(current)
      if (checked) {
        next.delete(pluginKey)
      } else {
        next.add(pluginKey)
      }
      return next
    })
  return { candidates, skipped, setPicked }
}
