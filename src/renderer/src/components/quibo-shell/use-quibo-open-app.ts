import { useState } from 'react'
import type { QuiboShellState } from './use-quibo-shell-state'

export type QuiboOpenApp = {
  id: string | null
  open: (id: string) => void
  close: () => void
}

/** The app whose page Apps shows. Leaving Apps, or another organisation or computer, forgets it. */
export function useQuiboOpenApp(
  {
    activeComputer,
    activeOrg,
    section,
    setSection
  }: Pick<QuiboShellState, 'activeComputer' | 'activeOrg' | 'section' | 'setSection'>,
  closeDrawer: () => void
): QuiboOpenApp {
  // App ids repeat across organisations.
  const scope = `${activeComputer.id}:${activeOrg?.name}`
  const [opened, setOpened] = useState<{ scope: string; id: string } | null>(null)
  if (opened && (section !== 'apps' || opened.scope !== scope)) {
    setOpened(null)
  }
  return {
    id: opened?.id ?? null,
    open: (id) => {
      closeDrawer()
      setOpened({ scope, id })
      setSection('apps')
    },
    close: () => setOpened(null)
  }
}
