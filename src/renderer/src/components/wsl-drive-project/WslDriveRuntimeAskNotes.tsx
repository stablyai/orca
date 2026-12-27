// The project card's notes on what else lives in WSL and how to keep working there.
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'

export function WslDriveRuntimeAskNotes({
  name,
  distro,
  otherDistro,
  hasWslFolder,
  cloneOffer
}: {
  name: string
  distro: string
  otherDistro: string | null
  hasWslFolder: boolean
  cloneOffer: 'now' | 'later' | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {otherDistro ? (
        <p className="text-muted-foreground">
          {t(
            'wslDriveRuntimeAsk.project.otherDistro',
            'A workspace of {{name}} is inside {{otherDistro}}. Its terminals keep starting in {{otherDistro}} whichever you choose.',
            { name, otherDistro }
          )}
        </p>
      ) : null}
      {hasWslFolder ? (
        <p className="text-muted-foreground">
          {t(
            'wslDriveRuntimeAsk.project.wslFolder',
            'Part of {{name}} is inside {{distro}}, so it can’t switch to Windows as a whole. Clone its Windows-drive repository into {{distro}}, or remove the WSL folder from the project first.',
            { name, distro }
          )}
        </p>
      ) : null}
      {cloneOffer ? (
        <p className="text-muted-foreground">
          {cloneOffer === 'now'
            ? t(
                'wslDriveRuntimeAsk.project.cloneOffer',
                'To keep working in {{distro}}, clone the repository into it instead. Uncommitted work is not copied over.',
                { distro }
              )
            : t(
                'wslDriveRuntimeAsk.project.cloneLater',
                'To keep working in {{distro}}, add it as a WSL host in Settings and clone the repository there. Uncommitted work is not copied over.',
                { distro }
              )}
        </p>
      ) : null}
    </>
  )
}
