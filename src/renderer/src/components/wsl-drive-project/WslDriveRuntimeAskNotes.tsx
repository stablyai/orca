// Why the project card asks, and its notes on what else lives in WSL and how to keep working there.
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'

export function WslDriveRuntimeAskNotes({
  name,
  distro,
  otherDistro,
  hasWslFolder,
  runsWindowsGit,
  cloneOffer
}: {
  name: string
  distro: string
  otherDistro: string | null
  hasWslFolder: boolean
  runsWindowsGit: boolean
  cloneOffer: 'now' | 'later' | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <p className="text-muted-foreground">
        {runsWindowsGit
          ? t(
              'wslDriveRuntimeAsk.project.whyMixed',
              'Orca already runs Git for {{name}} on Windows, but starts its agents and terminals in {{distro}}. Orca is ending support for this mix. Run them on Windows too (recommended), or clone the project into {{distro}} to keep them there. You may need to sign in to your agents again on Windows.',
              { name, distro }
            )
          : t(
              'wslDriveRuntimeAsk.project.why',
              '{{name}} is on a Windows drive but runs in {{distro}}. Orca is ending support for that, so run it on Windows instead (recommended). Agents may need you to sign in again on Windows.',
              { name, distro }
            )}
      </p>
      {runsWindowsGit ? (
        <p className="text-muted-foreground">
          {t(
            'wslDriveRuntimeAsk.project.ownTerminal',
            'You can still open a {{distro}} terminal yourself.',
            { distro }
          )}
        </p>
      ) : null}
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
