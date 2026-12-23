import { useState } from 'react'
import type { QuiboShellState } from './use-quibo-shell-state'

export type QuiboOpenApp = {
  id: string | null
  /** Counts the requests for its secrets; 0 starts on its pull requests. */
  secretsRequest: number
  open: (id: string) => void
  openSecrets: (id: string) => void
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
  const [opened, setOpened] = useState<{
    scope: string
    id: string
    secretsRequest: number
  } | null>(null)
  if (opened && (section !== 'apps' || opened.scope !== scope)) {
    setOpened(null)
  }
  const show = (id: string, secrets: boolean): void => {
    closeDrawer()
    setOpened((current) => {
      const secretsRequest = current?.id === id ? current.secretsRequest : 0
      return { scope, id, secretsRequest: secretsRequest + (secrets ? 1 : 0) }
    })
    setSection('apps')
  }
  return {
    id: opened?.id ?? null,
    secretsRequest: opened?.secretsRequest ?? 0,
    open: (id) => show(id, false),
    openSecrets: (id) => show(id, true),
    close: () => setOpened(null)
  }
}
