import { useCallback, useEffect, useRef, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { OrcaVmRecipe } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  isOpenShellRecipe,
  listOpenShellRecipes
} from '../../../../../shared/remote-runtime/openshell/openshell-recipe'
import type { EphemeralVmFailure } from '../../../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { ephemeralVmErrorText } from '@/runtime/ephemeral-vm/ephemeral-vm-error-copy'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

type RunTargetSettings = Pick<GlobalSettings, 'experimentalEphemeralVms' | 'openShell'>

type EphemeralVmRecipeOptionsArgs = {
  settings: RunTargetSettings | null | undefined
  repoId: string | null
  repoIsGit: boolean
  repoConnectionId: string | null
  repoExecutionHostId: ExecutionHostId | null
  projectGroupTarget: boolean
  initialRecipeId?: string
}

export function useEphemeralVmRecipeOptions(args: EphemeralVmRecipeOptionsArgs): {
  /** Cloud VM shows every recipe; OpenShell alone shows only its built-in recipe. */
  enabled: boolean
  recipes: OrcaVmRecipe[]
  selectedRecipeId: string | null
  setSelectedRecipeId: (recipeId: string | null) => void
  error: string | null
} {
  const [recipes, setRecipes] = useState<OrcaVmRecipe[]>([])
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null)
  // Failures stay coded until render so a language switch relocalizes them.
  const [errors, setErrors] = useState<EphemeralVmFailure[]>([])
  const requestGeneration = useRef(0)
  const cloudVmRecipesEnabled = args.settings?.experimentalEphemeralVms === true
  const openShellListed = listOpenShellRecipes(args.settings?.openShell).length > 0
  const enabled = cloudVmRecipesEnabled || openShellListed
  const canLoad =
    enabled &&
    Boolean(args.repoId) &&
    args.repoIsGit &&
    !args.repoConnectionId &&
    args.repoExecutionHostId === LOCAL_EXECUTION_HOST_ID &&
    !args.projectGroupTarget

  const load = useCallback(
    (resetSelection: boolean): void => {
      const generation = ++requestGeneration.current
      if (resetSelection) {
        setRecipes([])
        setSelectedRecipeId(null)
        setErrors([])
      }
      if (!canLoad || !args.repoId) {
        return
      }
      void window.api.ephemeralVm
        .listRecipes({ repoId: args.repoId })
        .then((result) => {
          if (generation !== requestGeneration.current) {
            return
          }
          const nextRecipes = (result.recipes ?? []).filter((recipe) =>
            isOpenShellRecipe(recipe) ? openShellListed : cloudVmRecipesEnabled
          )
          setRecipes(nextRecipes)
          setSelectedRecipeId((current) => {
            if (resetSelection) {
              return args.initialRecipeId &&
                nextRecipes.some((recipe) => recipe.id === args.initialRecipeId)
                ? args.initialRecipeId
                : null
            }
            return current && nextRecipes.some((recipe) => recipe.id === current) ? current : null
          })
          const diagnosticMessages = (cloudVmRecipesEnabled ? (result.diagnostics ?? []) : []).map(
            (diagnostic) => {
              const recipeLabel = `environmentRecipes[${diagnostic.index}]`
              const fieldLabel = diagnostic.field ? `.${diagnostic.field}` : ''
              return { error: `${recipeLabel}${fieldLabel}: ${diagnostic.message}` }
            }
          )
          setErrors([
            ...(result.status === 'error' && result.message
              ? [
                  {
                    error: result.message,
                    errorCode: result.messageCode,
                    errorParams: result.messageParams
                  }
                ]
              : []),
            ...diagnosticMessages
          ])
        })
        .catch((cause) => {
          if (generation !== requestGeneration.current) {
            return
          }
          setRecipes([])
          setSelectedRecipeId(null)
          setErrors([{ error: errorMessage(cause) }])
        })
    },
    [args.initialRecipeId, args.repoId, canLoad, cloudVmRecipesEnabled, openShellListed]
  )

  useEffect(() => {
    load(true)
    return () => {
      requestGeneration.current += 1
    }
  }, [load])

  useEffect(() => {
    if (!window.api.plugins?.onChanged) {
      return
    }
    return window.api.plugins.onChanged((event) => {
      if (event?.contentPacksChanged ?? true) {
        load(false)
      }
    })
  }, [load])

  useUiLanguageRevision()
  const error = errors.map(ephemeralVmErrorText).filter(Boolean).join('\n') || null
  return { enabled, recipes, selectedRecipeId, setSelectedRecipeId, error }
}
