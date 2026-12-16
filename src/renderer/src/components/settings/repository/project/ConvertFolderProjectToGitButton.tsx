import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'

/** Switches a Folder project to Git; the host refuses, with a reason, unless its folder can become a Git project. */
export function ConvertFolderProjectToGitButton({
  onOpen,
  disabled
}: {
  /** Resolves null on success, or the host's reason (possibly empty) on failure. */
  onOpen: () => Promise<string | null>
  /** True while the section saves members, so the two writes never overlap. */
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [opening, setOpening] = useState(false)
  const open = async (): Promise<void> => {
    setOpening(true)
    const failure = await onOpen()
    setOpening(false)
    if (failure !== null) {
      toast.error(
        failure ||
          t(
            'settings.repository.convertToGit.failed',
            "Couldn't open this project as Git. Check that its folder is the top folder of a Git repository and that its host is reachable."
          )
      )
    }
  }
  return (
    <Button
      variant="outline"
      size="xs"
      className="mt-1.5"
      disabled={opening || disabled}
      onClick={() => void open()}
    >
      {t('settings.repository.convertToGit.action', 'Open as Git repository')}
    </Button>
  )
}
