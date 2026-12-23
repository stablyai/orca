import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboComputerAgents } from './quibo-computer-agents'

/** The organisation's agents on one computer, in words. */
export function QuiboComputerAgentsText({
  agents,
  orgName
}: {
  agents: QuiboComputerAgents | undefined
  orgName: string
}): React.JSX.Element {
  const t = useTranslate()
  const org = orgName
  switch (agents?.state) {
    case 'known':
      return (
        <>
          {t('quibo.shell.computerAgents.running', '{{org}}: {{count}} agents running', {
            org,
            count: agents.running,
            defaultValue_one: '{{org}}: {{count}} agent running'
          })}
          {agents.waiting > 0 ? (
            <span className="text-status-warning-text">
              {' · '}
              {t('quibo.shell.agents.waitingCount', '{{count}} waiting', {
                count: agents.waiting
              })}
            </span>
          ) : null}
        </>
      )
    case 'none':
      return <>{t('quibo.shell.computerAgents.none', 'Does not have {{org}}', { org })}</>
    case 'not-listed':
      return (
        <>
          {t(
            'quibo.shell.computerAgents.notListed',
            '{{org}}: its engine does not list this computer',
            { org }
          )}
        </>
      )
    case 'unknown':
    case undefined:
      return <>{t('quibo.shell.computerAgents.unknown', '{{org}}: agents unknown', { org })}</>
  }
}
