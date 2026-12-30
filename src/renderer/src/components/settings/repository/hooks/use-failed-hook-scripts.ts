import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  HookSettingsChange,
  RepoHookSettings
} from '#shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '#shared/repository/repo-types'
import { getHookSettingsDraft, type LocalHookName } from './repository-hook-settings-draft'

/** A script whose save failed, and the stored one it was meant to replace. */
type FailedScript = { text: string; over: string | undefined }
type FailedScripts = Partial<Record<LocalHookName, FailedScript>>

/** A script stored since the failed save left is newer than the failed text. */
function withoutReplaced(
  { setup, archive }: FailedScripts,
  stored: RepoHookSettings['scripts']
): FailedScripts {
  return {
    ...(setup?.over === stored.setup && { setup }),
    ...(archive?.over === stored.archive && { archive })
  }
}

/** Scripts to show again after a failed save. They are never pending: only the owner's next edit or option click sends them. */
export function useFailedHookScripts(hookSettings: Repo['hookSettings']): {
  failedSetup: string | undefined
  failedArchive: string | undefined
  /** Call when a save leaves; call the result if it fails. */
  watchScripts: (change: HookSettingsChange) => () => void
  forgetFailedScript: (hookName: LocalHookName) => void
  forgetFailedScripts: () => void
} {
  const [failed, setFailed] = useState<FailedScripts>({})
  const storedRef = useRef(getHookSettingsDraft(hookSettings).scripts)
  useEffect(() => {
    const stored = getHookSettingsDraft(hookSettings).scripts
    storedRef.current = stored
    setFailed((shown) => withoutReplaced(shown, stored))
  }, [hookSettings])

  const watchScripts = useCallback(({ setupScript, archiveScript }: HookSettingsChange) => {
    const { setup, archive } = storedRef.current
    return () =>
      setFailed((shown) =>
        withoutReplaced(
          {
            ...shown,
            ...(setupScript !== undefined && { setup: { text: setupScript, over: setup } }),
            ...(archiveScript !== undefined && { archive: { text: archiveScript, over: archive } })
          },
          storedRef.current
        )
      )
  }, [])

  return {
    failedSetup: failed.setup?.text,
    failedArchive: failed.archive?.text,
    watchScripts,
    forgetFailedScript: useCallback(
      (hookName) => setFailed((shown) => ({ ...shown, [hookName]: undefined })),
      []
    ),
    forgetFailedScripts: useCallback(() => setFailed({}), [])
  }
}
