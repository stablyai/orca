import { useMemo, useRef, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { recomputeOn } from '../../hooks/recompute-on'
import { useShellStorage } from '../../platform/shell-storage/shell-storage'
import { useImportedTerminalFontReader } from '../../platform/terminal-fonts/imported-terminal-font-files'
import { loadImportedTerminalFontChoice } from '../../storage/preferences'
import type { ImportedTerminalFont } from './imported-terminal-font'

/** The imported terminal font for a session's terminals; null draws the picked font alone. */
export function useImportedTerminalFont(): ImportedTerminalFont | null {
  const shellStorage = useShellStorage()
  const read = useImportedTerminalFontReader()
  const [font, setFont] = useState<ImportedTerminalFont | null>(null)
  // Why: the file is the expensive read; skip it while the stored choice is unchanged.
  const settledFileRef = useRef<string | null>(null)
  // Re-read on Settings return (the app) and on each republished page storage (a mounted page), without remounting panes.
  useFocusEffect(
    useMemo(
      () =>
        recomputeOn([shellStorage], () => () => {
          let active = true
          void (async () => {
            const choice = await loadImportedTerminalFontChoice()
            const fileName = choice?.fileName ?? null
            if (!active || fileName === settledFileRef.current) {
              return
            }
            const next = choice ? await read(choice).catch(() => null) : null
            if (active) {
              // A failed read stays unsettled, so the next focus or storage republish tries it again.
              settledFileRef.current = choice && !next ? null : fileName
              setFont(next)
            }
          })()
          return () => {
            active = false
          }
        }),
      [read, shellStorage]
    )
  )
  return font
}
