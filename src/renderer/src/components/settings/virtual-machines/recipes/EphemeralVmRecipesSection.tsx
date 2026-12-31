import { Loader2, RefreshCw } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { appStoreActions } from '@/store/actions'
import { Button } from '@/components/ui/button'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '@/components/settings/section-layout/SettingsGroup'
import { EphemeralVmRecipeRow } from './EphemeralVmRecipeRow'

type RecipeCatalogEntry = Awaited<
  ReturnType<typeof window.api.ephemeralVm.listRecipeCatalog>
>[number]

export function EphemeralVmRecipesSection(): React.JSX.Element {
  const t = useTranslate()
  const openModal = appStoreActions.openModal
  const [catalog, setCatalog] = useState<RecipeCatalogEntry[]>([])
  const [credentialEnvNames, setCredentialEnvNames] = useState<string[] | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const mountedRef = useMountedRef()
  const refreshGenerationRef = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const generation = ++refreshGenerationRef.current
    if (mountedRef.current) {
      setIsLoading(true)
    }
    try {
      const nextCatalog = await window.api.ephemeralVm.listRecipeCatalog()
      if (mountedRef.current && generation === refreshGenerationRef.current) {
        setCatalog(nextCatalog)
      }
    } catch (error) {
      if (mountedRef.current && generation === refreshGenerationRef.current) {
        toast.error(
          readIpcErrorDetail(error) ??
            translate(
              'auto.components.settings.EphemeralVmsPane.loadError',
              'Could not load recipes.'
            )
        )
      }
    } finally {
      if (mountedRef.current && generation === refreshGenerationRef.current) {
        setIsLoading(false)
      }
    }
  }, [mountedRef])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    // The warning is advisory; if the names can't be read the list still works without it.
    void window.api.ephemeralVm
      .listCredentialEnvNames()
      .then((names) => {
        if (mountedRef.current) {
          setCredentialEnvNames(names)
        }
      })
      .catch(() => undefined)
  }, [mountedRef])

  useEffect(() => {
    if (!window.api.plugins?.onChanged) {
      return
    }
    return window.api.plugins.onChanged((event) => {
      if (event?.contentPacksChanged ?? true) {
        void refresh()
      }
    })
  }, [refresh])

  const openWorkspaceComposerForRecipe = (repoId: string, recipeId: string): void => {
    openModal('new-workspace-composer', {
      initialRepoId: repoId,
      initialEphemeralVmRecipeId: recipeId,
      telemetrySource: 'settings'
    })
  }

  const recipes = catalog.flatMap((entry) => entry.recipes.map((recipe) => ({ entry, recipe })))

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm font-medium">
            {t('auto.components.settings.EphemeralVmsPane.recipes', 'Recipes')}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.EphemeralVmsPane.recipesHelp',
              'Launch workspaces with recipes from orca.yaml or enabled plugins.'
            )}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={t(
            'auto.components.settings.EphemeralVmsPane.cloudVmRefresh',
            'Refresh Cloud VM recipes'
          )}
          onClick={() => void refresh()}
          disabled={isLoading}
        >
          {isLoading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
        </Button>
      </div>

      <div className="rounded-lg border border-border/50 bg-card/30">
        {recipes.length === 0 ? (
          <div className="px-3 py-4 text-sm text-muted-foreground">
            {isLoading
              ? t('auto.components.settings.EphemeralVmsPane.checking', 'Checking recipes...')
              : t('auto.components.settings.EphemeralVmsPane.none', 'No recipes found yet.')}
          </div>
        ) : (
          <div
            className={cn(
              'divide-y divide-border/50',
              // Past five recipes the list scrolls in its card; the cap shows about five and a half rows.
              recipes.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
                'max-h-[21rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
            )}
          >
            {recipes.map(({ entry, recipe }) => (
              <EphemeralVmRecipeRow
                key={`${entry.repoId}:${recipe.id}`}
                entry={entry}
                recipe={recipe}
                credentialEnvNames={credentialEnvNames}
                onUse={() => openWorkspaceComposerForRecipe(entry.repoId, recipe.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
