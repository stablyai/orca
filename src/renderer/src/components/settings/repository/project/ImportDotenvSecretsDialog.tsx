import { useMemo, useRef, useState } from 'react'
import { FileUp, Loader2, ShieldCheck, Variable } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { Project } from '../../../../../../shared/project/project-types'
import {
  isLikelySecretEnvKey,
  normalizeSecretPathScope
} from '../../../../../../shared/project/secrets/secret-scope-matching'
import { ImportDotenvScopeFields } from './ImportDotenvScopeFields'
import { lastPathSegment, matchFolderToProject } from './dotenv-project-matching'
import { parseDotenvBlock } from './parse-dotenv-block'

export type DotenvImportClassification = 'sealed' | 'direct' | 'env' | 'skip'
export type DotenvImportTargetScope = 'project' | 'folder' | 'global'

export type DotenvImportBatch = {
  scope: DotenvImportTargetScope
  projectId?: string
  pathScope?: string
  secrets: { name: string; value: string; agentExposure: 'sealed' | 'direct' }[]
  envVars: Record<string, string>
}

type ImportDotenvSecretsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  allowProjectScopes: boolean
  projects?: readonly Project[]
  initialProjectId?: string
  folderSuggestions?: readonly string[]
  onImport: (batch: DotenvImportBatch) => Promise<void>
}

function isClassification(value: string): value is DotenvImportClassification {
  return value === 'sealed' || value === 'direct' || value === 'env' || value === 'skip'
}

const EMPTY_SUGGESTIONS: readonly string[] = []
const EMPTY_PROJECTS: readonly Project[] = []

export function ImportDotenvSecretsDialog({
  open,
  onOpenChange,
  allowProjectScopes,
  projects = EMPTY_PROJECTS,
  initialProjectId,
  folderSuggestions = EMPTY_SUGGESTIONS,
  onImport
}: ImportDotenvSecretsDialogProps): React.JSX.Element {
  const t = useTranslate()
  const fileRef = useRef<HTMLInputElement>(null)
  const [rawText, setRawText] = useState('')
  const hasProjects = projects.length > 0
  const showScopeControls = allowProjectScopes || hasProjects
  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    initialProjectId ?? projects[0]?.id ?? ''
  )
  const [scope, setScope] = useState<DotenvImportTargetScope>(
    showScopeControls ? 'folder' : 'global'
  )
  const [folderPath, setFolderPath] = useState(folderSuggestions[0] ?? '')
  const [detectedSourcePath, setDetectedSourcePath] = useState<string | null>(null)
  const [overrides, setOverrides] = useState<Record<string, DotenvImportClassification>>({})
  const [busy, setBusy] = useState(false)

  const effectiveProjectId = selectedProjectId || initialProjectId || projects[0]?.id || ''
  const selectedProject = useMemo(
    () => projects.find((p) => p.id === effectiveProjectId) ?? null,
    [projects, effectiveProjectId]
  )
  const effectiveFolderSuggestions = useMemo(() => {
    if (folderSuggestions.length > 0) {
      return folderSuggestions
    }
    return [
      ...new Set(
        (selectedProject?.members ?? [])
          .map((m) => (m.relativePath || m.displayName || '').trim())
          .filter(Boolean)
      )
    ]
  }, [folderSuggestions, selectedProject])

  const parsed = useMemo(() => parseDotenvBlock(rawText), [rawText])

  const rows = useMemo(
    () =>
      parsed.entries.map(([key, value]) => {
        const mode: DotenvImportClassification =
          overrides[key] ?? (isLikelySecretEnvKey(key) ? 'sealed' : 'env')
        return { key, value, mode }
      }),
    [parsed.entries, overrides]
  )

  const sealedCount = rows.filter((r) => r.mode === 'sealed').length
  const directCount = rows.filter((r) => r.mode === 'direct').length
  const envCount = rows.filter((r) => r.mode === 'env').length
  const activeCount = sealedCount + directCount + envCount

  const applyAllMode = (mode: DotenvImportClassification | 'auto'): void => {
    if (mode === 'auto') {
      setOverrides({})
      return
    }
    const next: Record<string, DotenvImportClassification> = {}
    for (const [key] of parsed.entries) {
      next[key] = mode
    }
    setOverrides(next)
  }

  const handlePickDotenvFile = async (): Promise<void> => {
    if (window.api?.cliVault?.pickDotenvFile) {
      const picked = await window.api.cliVault.pickDotenvFile()
      if (picked.canceled) {
        return
      }
      setRawText(picked.content)
      setDetectedSourcePath(picked.filePath)
      const matched = matchFolderToProject(picked.folderPath, projects)
      if (matched) {
        setSelectedProjectId(matched.projectId)
        setScope('folder')
        setFolderPath(matched.relativeFolder)
      } else if (showScopeControls) {
        const folderName = lastPathSegment(picked.folderPath)
        setScope('folder')
        if (folderName) {
          setFolderPath(folderName)
        }
      }
      return
    }
    fileRef.current?.click()
  }

  const handleSubmit = async (): Promise<void> => {
    const normalizedFolder = scope === 'folder' ? normalizeSecretPathScope(folderPath) : undefined
    if (scope === 'folder' && !normalizedFolder) {
      toast.error(
        t(
          'settings.project.secrets.invalidFolderScope',
          'Enter a valid relative folder path (e.g. apps/backend).'
        )
      )
      return
    }
    if ((scope === 'project' || scope === 'folder') && hasProjects && !effectiveProjectId) {
      toast.error(t('settings.secretsVault.selectProjectError', 'Select a target project.'))
      return
    }
    const secrets: DotenvImportBatch['secrets'] = []
    const envVars: Record<string, string> = {}
    for (const row of rows) {
      if (row.mode === 'sealed' || row.mode === 'direct') {
        secrets.push({ name: row.key, value: row.value, agentExposure: row.mode })
      } else if (row.mode === 'env') {
        envVars[row.key] = row.value
      }
    }
    if (secrets.length === 0 && Object.keys(envVars).length === 0) {
      return
    }
    setBusy(true)
    try {
      await onImport({
        scope,
        projectId: scope === 'global' ? undefined : effectiveProjectId || undefined,
        pathScope: normalizedFolder,
        secrets,
        envVars
      })
      setRawText('')
      setDetectedSourcePath(null)
      setOverrides({})
      onOpenChange(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent surface="security" className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t('settings.project.secrets.importDotenvTitle', 'Import .env into sealed secrets')}
          </DialogTitle>
        </DialogHeader>

        <div className="scrollbar-sleek max-h-[78vh] space-y-3 overflow-y-auto pr-1 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.project.secrets.importDotenvDesc',
                'Secret-like keys are encrypted in Orca vault and shielded from agents; plain config goes to env vars.'
              )}
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".env,.env.*,text/plain"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (!file) {
                  return
                }
                void file.text().then((text) => setRawText(text))
              }}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void handlePickDotenvFile()}
            >
              <FileUp className="size-3.5" />
              {t('settings.project.secrets.chooseEnvFile', 'Load .env file')}
            </Button>
          </div>
          {detectedSourcePath ? (
            <p className="truncate font-mono text-2xs text-muted-foreground">
              {detectedSourcePath}
            </p>
          ) : null}

          {showScopeControls ? (
            <ImportDotenvScopeFields
              scope={scope}
              onScopeChange={setScope}
              projects={projects}
              selectedProjectId={effectiveProjectId}
              onProjectChange={setSelectedProjectId}
              folderPath={folderPath}
              onFolderPathChange={setFolderPath}
              folderSuggestions={effectiveFolderSuggestions}
              disabled={busy}
            />
          ) : null}

          <textarea
            value={rawText}
            disabled={busy}
            onChange={(e) => setRawText(e.target.value)}
            rows={5}
            placeholder={t(
              'settings.project.secrets.pasteDotenvPlaceholder',
              'Paste .env lines here (KEY=VALUE) or click "Load .env file" above…'
            )}
            className="scrollbar-sleek w-full rounded-md border border-border/60 bg-background px-3 py-2 font-mono text-xs text-foreground outline-none focus:border-ring"
          />

          {rows.length > 0 ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">
                  {t(
                    'settings.project.secrets.importSummary',
                    '{{sealed}} sealed · {{direct}} direct · {{env}} plain env',
                    { sealed: sealedCount, direct: directCount, env: envCount }
                  )}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => applyAllMode('auto')}
                  >
                    {t('settings.project.secrets.bulkAuto', 'Auto')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => applyAllMode('sealed')}
                  >
                    {t('settings.project.secrets.bulkAllSealed', 'All sealed')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => applyAllMode('env')}
                  >
                    {t('settings.project.secrets.bulkAllEnv', 'All plain')}
                  </Button>
                </div>
              </div>

              <ul className="scrollbar-sleek max-h-56 divide-y divide-border/60 overflow-y-auto rounded-md border border-border/60">
                {rows.map((row) => (
                  <li key={row.key} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      {row.mode === 'sealed' || row.mode === 'direct' ? (
                        <ShieldCheck className="size-3.5 shrink-0 text-status-success" />
                      ) : (
                        <Variable className="size-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <span className="truncate font-mono text-xs">{row.key}</span>
                    </div>
                    <Select
                      value={row.mode}
                      disabled={busy}
                      onValueChange={(value) => {
                        if (isClassification(value)) {
                          setOverrides((prev) => ({ ...prev, [row.key]: value }))
                        }
                      }}
                    >
                      <SelectTrigger className="h-7 w-40 shrink-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="sealed">
                          {t('settings.project.secrets.modeSealed', 'Sealed secret')}
                        </SelectItem>
                        <SelectItem value="direct">
                          {t('settings.project.secrets.modeDirect', 'Direct secret')}
                        </SelectItem>
                        <SelectItem value="env">
                          {t('settings.project.secrets.modeEnv', 'Plain env var')}
                        </SelectItem>
                        <SelectItem value="skip">
                          {t('settings.project.secrets.modeSkip', 'Skip')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              disabled={busy || activeCount === 0}
              onClick={() => void handleSubmit()}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.project.secrets.importSubmit', 'Import {{count}} item(s)', {
                count: activeCount
              })}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
