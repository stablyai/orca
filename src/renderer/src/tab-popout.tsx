import React, { useEffect } from 'react'
import ReactDOM from 'react-dom/client'
import { PanelBottomClose } from 'lucide-react'
import { Button } from './components/ui/button'
import './assets/main.css'

function readTargetFromSearch(): {
  tabId: string
  worktreeId: string
  title: string
  kind: 'chat' | 'terminal'
  sessionId: string | null
} {
  const params = new URLSearchParams(window.location.search)
  return {
    tabId: params.get('tabId') ?? '',
    worktreeId: params.get('worktreeId') ?? '',
    title: params.get('title') ?? 'Floating Tab',
    kind: params.get('kind') === 'terminal' ? 'terminal' : 'chat',
    sessionId: params.get('sessionId')
  }
}

function TabPopoutShell(): React.JSX.Element {
  const target = readTargetFromSearch()

  useEffect(() => {
    document.title = target.title
  }, [target.title])

  const handleDock = (): void => {
    if (target.tabId) {
      void window.api?.tabPopout?.dock(target.tabId)
    }
  }

  return (
    <div className="flex h-screen w-screen flex-col bg-background text-foreground">
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{target.title}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {target.kind === 'chat' ? 'Agent Chat' : 'Terminal'}
          </span>
        </div>
        <Button size="sm" variant="outline" onClick={handleDock} disabled={!target.tabId}>
          <PanelBottomClose className="mr-1.5 size-3.5" />
          Dock to main window
        </Button>
      </header>
      <main className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <p className="font-medium text-foreground">{target.title}</p>
        <p>
          {target.sessionId
            ? `Session ${target.sessionId} is detached in this window.`
            : `Tab ${target.tabId} is detached in this window.`}
        </p>
      </main>
    </div>
  )
}

const rootElement = document.getElementById('root')
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <TabPopoutShell />
    </React.StrictMode>
  )
}
