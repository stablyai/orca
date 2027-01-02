import { useEffect, useState } from 'react'
import TerminalPane from '@/components/terminal-pane/TerminalPane'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { InstallerRun } from './installer-run'

/** Shows an installer's terminal. Hiding it leaves the installer alone. */
export default function InstallerTerminal({
  run: { tabId, worktreeId },
  label
}: {
  run: InstallerRun
  label: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const open = useAppStoreKey('tabsByWorktree', (tabs) => Boolean(tabs[worktreeId]?.length))
  const [cwd, setCwd] = useState<string | null>(null)
  useEffect(() => {
    let shown = true
    void window.api.app.getFloatingTerminalCwd({ path: '~' }).then((home) => shown && setCwd(home))
    return () => {
      shown = false
    }
  }, [])
  if (!open) {
    return null
  }
  return (
    <section
      aria-label={t('accounts.directory.installerTerminal', '{{agent}} CLI', { agent: label })}
      className="relative h-32 overflow-hidden rounded-xl border border-border bg-background"
    >
      {cwd && (
        <TerminalPane
          tabId={tabId}
          worktreeId={worktreeId}
          cwd={cwd}
          isActive
          isVisible
          showSplitButton={false}
          onPtyExit={() =>
            appStoreActions.closeTab(tabId, { recordInteraction: false, reason: 'pty-exit' })
          }
          onCloseTab={() =>
            appStoreActions.closeTab(tabId, { recordInteraction: false, reason: 'cleanup' })
          }
        />
      )}
    </section>
  )
}
