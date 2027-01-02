import React from 'react'
import { useTranslate } from '@/i18n/use-translate'

const SHOWN = 8

/** The names of files that exist only in an old folder; a `.env` first, as people miss it first. */
export function WslDriveOldFolderFiles({
  files
}: {
  files: { names: string[]; total: number }
}): React.JSX.Element {
  const t = useTranslate()
  const names = files.names
    .toSorted((a, b) => Number(isEnvFile(b)) - Number(isEnvFile(a)))
    .slice(0, SHOWN)
    .join(', ')
  const more = files.total - Math.min(files.names.length, SHOWN)
  return (
    <>
      {more > 0
        ? t('wslDriveWorktreeMove.filesAndMore', '{{names}} and {{more}} more', { names, more })
        : names}
    </>
  )
}

export const isEnvFile = (name: string): boolean => /(^|\/)\.env(\.|$)/.test(name)
