import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import type { RepositoryPaneRepoUpdate } from '../repository-pane-repo-update'

/** Switches a paired host's Folder project to Git; the host refuses unless its folder is a Git root. */
export function ConvertFolderProjectToGitButton({
  repoId,
  updateRepo
}: {
  repoId: string
  updateRepo: (repoId: string, updates: RepositoryPaneRepoUpdate) => void | Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [converting, setConverting] = useState(false)
  const convert = async (): Promise<void> => {
    setConverting(true)
    const converted = await updateRepo(repoId, { kind: 'git' })
    setConverting(false)
    if (converted === false) {
      toast.error(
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
      disabled={converting}
      onClick={() => void convert()}
    >
      {t('settings.repository.convertToGit.action', 'Open as Git repository')}
    </Button>
  )
}
