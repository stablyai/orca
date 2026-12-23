import { useTeamCopy } from './team-copy'
import { lazy, Suspense, useEffect, useState } from 'react'
import { UsersRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ClientConfig } from '../../../../shared/team/contracts'

const Panel = lazy(() => import('./TeamPanel'))
export function TeamEntry({ settings = false }: { settings?: boolean }) {
  const copy = useTeamCopy()
  const [config, setConfig] = useState<ClientConfig | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let active = true
    void window.api?.team
      ?.config()
      .then((value) => {
        if (active) {
          setConfig(value)
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])
  if (!config) {
    return null
  }
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="w-full justify-start"
        onClick={() => setOpen(true)}
      >
        <UsersRound />
        {copy.open}
        {settings && <span className="truncate text-xs text-muted-foreground">{config.url}</span>}
      </Button>
      {open && (
        <Suspense
          fallback={<span className="px-3 text-xs text-muted-foreground">{copy.loading}</span>}
        >
          <Panel config={config} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  )
}
