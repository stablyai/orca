import { useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  FolderLock,
  HelpCircle,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Trash2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSecretSandboxStatus } from '../../../../../shared/agent-secrets/agent-secret-sandbox'
import {
  createDefaultAgentSecretShieldConfig,
  type AgentSecretShieldConfig,
  type FileProtectionMode,
  type FileProtectionRule
} from '../../../../../shared/agent-secrets/file-protection-rules'
import { SettingsBadge } from '../form-controls/SettingsFormControls'

type AgentFileProtectionCardProps = {
  shield: AgentSecretSandboxStatus | null
  saving: boolean
  onUpdateConfig: (patch: Partial<AgentSecretShieldConfig>) => Promise<void>
  onOpenInfo: () => void
}

const MODE_LABELS: Record<FileProtectionMode, string> = {
  'soft-scrub': 'Soft + Scrub',
  hard: 'Hard (OS)',
  allow: 'Allow'
}

export function AgentFileProtectionCard({
  shield,
  saving,
  onUpdateConfig,
  onOpenInfo
}: AgentFileProtectionCardProps): React.JSX.Element {
  const t = useTranslate()
  const config = shield?.config ?? createDefaultAgentSecretShieldConfig()
  const controlsDisabled = saving || !shield?.config
  const [rulesOpen, setRulesOpen] = useState(true)
  const [homePathsOpen, setHomePathsOpen] = useState(false)
  const [newPattern, setNewPattern] = useState('')
  const [newMode, setNewMode] = useState<FileProtectionMode>('soft-scrub')

  const homeOptions = shield?.homePathOptions ?? []
  const existingHomeOptions = homeOptions.filter((opt) => opt.exists)
  const enabledHomeCount = existingHomeOptions.filter((opt) => opt.enabled).length
  const activeRuleCount = config.fileRules.filter((r) => r.enabled).length

  const updateRule = (id: string, patch: Partial<FileProtectionRule>): void => {
    if (!shield?.config) {
      return
    }
    const nextRules = shield.config.fileRules.map((rule) =>
      rule.id === id ? { ...rule, ...patch } : rule
    )
    void onUpdateConfig({ fileRules: nextRules })
  }

  const removeRule = (id: string): void => {
    if (!shield?.config) {
      return
    }
    const nextRules = shield.config.fileRules.filter((rule) => rule.id !== id)
    void onUpdateConfig({ fileRules: nextRules })
  }

  const addRule = (): void => {
    if (!shield?.config) {
      return
    }
    const pattern = newPattern.trim()
    if (!pattern) {
      return
    }
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const nextRule: FileProtectionRule = {
      id,
      pattern,
      mode: newMode,
      enabled: true
    }
    setNewPattern('')
    void onUpdateConfig({ fileRules: [...shield.config.fileRules, nextRule] })
  }

  const toggleHomeSubpath = (subpath: string, enabled: boolean): void => {
    if (!shield?.config) {
      return
    }
    const current = new Set(shield.config.disabledHomeSubpaths)
    if (enabled) {
      current.delete(subpath)
    } else {
      current.add(subpath)
    }
    void onUpdateConfig({ disabledHomeSubpaths: [...current].sort() })
  }

  return (
    <div className="space-y-3 rounded-md border border-border/60 bg-card/50 px-3.5 py-3">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          {config.softScrubEnabled || shield?.enabled ? (
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-status-success" />
          ) : (
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">
                {t('settings.cliVault.shieldTitle', 'Agent file & secret protection')}
              </span>
              <SettingsBadge tone="muted">
                {shield === null
                  ? t('settings.cliVault.checking', 'Checking')
                  : shield.available
                    ? shield.backend
                    : t('settings.cliVault.unavailableBadge', 'OS sandbox unavailable')}
              </SettingsBadge>
              {config.softScrubEnabled ? (
                <SettingsBadge tone="accent">
                  {t('settings.secretsVault.softScrubBadge', 'Soft + Scrub on')}
                </SettingsBadge>
              ) : null}
              {shield?.enabled ? (
                <SettingsBadge tone="accent">
                  {t('settings.secretsVault.hardShieldBadge', 'Hard OS on')}
                </SettingsBadge>
              ) : null}
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="size-6 text-muted-foreground hover:text-foreground"
                aria-label={t(
                  'settings.secretsVault.shieldInfoAria',
                  'Learn how hybrid file protection works'
                )}
                onClick={onOpenInfo}
              >
                <HelpCircle className="size-3.5" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.secretsVault.hybridShieldSummary',
                'Keep normal .env files in your repos while blocking AI agents from reading sensitive patterns. Choose Soft + Scrub (apps & tests keep working) or Hard OS (surgical kernel block).'
              )}
            </p>
          </div>
        </div>
      </div>

      <div className="space-y-2 border-t border-border/50 pt-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-medium text-foreground">
              {t('settings.secretsVault.softScrubTitle', 'Mode 1: Soft + Scrub (Harness guard)')}
            </div>
            <p className="text-2xs text-muted-foreground">
              {t(
                'settings.secretsVault.softScrubDesc',
                'Blocks direct AI tool reads/greps on matched files and scrubs secret values from output. Backend, NestJS, tests, and dev scripts still read .env normally.'
              )}
            </p>
          </div>
          <Switch
            checked={config.softScrubEnabled}
            disabled={controlsDisabled}
            onCheckedChange={(checked) => void onUpdateConfig({ softScrubEnabled: checked })}
            aria-label={t('settings.secretsVault.softScrubToggleAria', 'Enable Soft + Scrub mode')}
          />
        </div>

        <div className="flex items-start justify-between gap-3 pt-1">
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-medium text-foreground">
              {t('settings.secretsVault.hardModeTitle', 'Mode 2: Hard (OS surgical sandbox)')}
            </div>
            <p className="text-2xs text-muted-foreground">
              {t(
                'settings.secretsVault.hardModeDesc',
                'Hides only Hard rules and selected $HOME paths at the OS level (bwrap / sandbox-exec). Leaves unrelated tools, Docker, and local processes untouched.'
              )}
            </p>
          </div>
          <Switch
            checked={Boolean(shield?.enabled)}
            disabled={!shield?.available || saving}
            onCheckedChange={(checked) => void onUpdateConfig({ enabled: checked })}
            aria-label={t(
              'settings.secretsVault.shieldToggleAria',
              'Enable Hard OS surgical sandbox'
            )}
          />
        </div>

        {shield?.backend === 'bubblewrap' && shield.enabled ? (
          <div className="flex items-start justify-between gap-3 rounded border border-border/40 bg-muted/20 px-2.5 py-2">
            <div className="min-w-0 space-y-0.5">
              <div className="text-2xs font-medium text-foreground">
                {t(
                  'settings.secretsVault.isolatePidTitle',
                  'Isolate PID namespace (--unshare-pid)'
                )}
              </div>
              <p className="text-2xs text-muted-foreground">
                {t(
                  'settings.secretsVault.isolatePidDesc',
                  'Optional. Hides host /proc from agents, but can break ps, lsof, and local service monitors.'
                )}
              </p>
            </div>
            <Switch
              checked={config.isolatePid}
              disabled={saving}
              onCheckedChange={(checked) => void onUpdateConfig({ isolatePid: checked })}
              aria-label={t(
                'settings.secretsVault.isolatePidAria',
                'Isolate PID namespace in Bubblewrap'
              )}
            />
          </div>
        ) : null}
      </div>

      <div className="border-t border-border/50 pt-2.5">
        <button
          type="button"
          className="flex w-full items-center justify-between text-left text-xs font-medium text-foreground hover:text-foreground/85"
          onClick={() => setRulesOpen((prev) => !prev)}
        >
          <span className="flex items-center gap-1.5">
            {rulesOpen ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            {t('settings.secretsVault.fileRulesHeading', 'File pattern rules')}
            <SettingsBadge tone="muted">{activeRuleCount}</SettingsBadge>
          </span>
          <span className="text-2xs font-normal text-muted-foreground">
            {t('settings.secretsVault.rulePrecedence', 'Allow > Hard > Soft + Scrub')}
          </span>
        </button>

        {rulesOpen ? (
          <div className="mt-2.5 space-y-2">
            <div className="space-y-1.5">
              {config.fileRules.map((rule) => (
                <div
                  key={rule.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/50 bg-background/60 px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-xs text-foreground">{rule.pattern}</div>
                    {rule.description ? (
                      <div className="truncate text-2xs text-muted-foreground">
                        {rule.description}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Select
                      value={rule.mode}
                      disabled={controlsDisabled}
                      onValueChange={(value) =>
                        updateRule(rule.id, { mode: value as FileProtectionMode })
                      }
                    >
                      <SelectTrigger className="h-7 w-[118px] text-2xs">
                        <SelectValue>{MODE_LABELS[rule.mode]}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="soft-scrub">Soft + Scrub</SelectItem>
                        <SelectItem value="hard">Hard (OS)</SelectItem>
                        <SelectItem value="allow">Allow</SelectItem>
                      </SelectContent>
                    </Select>
                    <Switch
                      checked={rule.enabled}
                      disabled={controlsDisabled}
                      onCheckedChange={(checked) => updateRule(rule.id, { enabled: checked })}
                      aria-label={`Toggle rule ${rule.pattern}`}
                    />
                    {!rule.builtIn ? (
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        disabled={controlsDisabled}
                        className="size-7 text-muted-foreground hover:text-destructive"
                        aria-label={`Delete rule ${rule.pattern}`}
                        onClick={() => removeRule(rule.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Input
                value={newPattern}
                onChange={(event) => setNewPattern(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addRule()
                  }
                }}
                placeholder={t(
                  'settings.secretsVault.addRulePlaceholder',
                  'Add glob pattern (e.g. **/.env.staging, **/credentials*.json)'
                )}
                className="h-8 min-w-[200px] flex-1 font-mono text-xs"
                disabled={controlsDisabled}
              />
              <Select
                value={newMode}
                disabled={controlsDisabled}
                onValueChange={(value) => setNewMode(value as FileProtectionMode)}
              >
                <SelectTrigger className="h-8 w-[124px] text-xs">
                  <SelectValue>{MODE_LABELS[newMode]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="soft-scrub">Soft + Scrub</SelectItem>
                  <SelectItem value="hard">Hard (OS)</SelectItem>
                  <SelectItem value="allow">Allow</SelectItem>
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={controlsDisabled || !newPattern.trim()}
                onClick={addRule}
              >
                <Plus className="mr-1 size-3.5" />
                {t('settings.secretsVault.addRuleButton', 'Add')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {existingHomeOptions.length > 0 ? (
        <div className="border-t border-border/50 pt-2.5">
          <button
            type="button"
            className="flex w-full items-center justify-between text-left text-xs font-medium text-foreground hover:text-foreground/85"
            onClick={() => setHomePathsOpen((prev) => !prev)}
          >
            <span className="flex items-center gap-1.5">
              {homePathsOpen ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
              <FolderLock className="size-3.5 text-muted-foreground" />
              {t('settings.secretsVault.homePathsHeading', '$HOME credential paths (Hard mode)')}
              <SettingsBadge tone="muted">
                {enabledHomeCount}/{existingHomeOptions.length}
              </SettingsBadge>
            </span>
            <span className="text-2xs font-normal text-muted-foreground">
              {t('settings.secretsVault.homePathsHint', 'Uncheck paths you want AI to keep using')}
            </span>
          </button>

          {homePathsOpen ? (
            <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {existingHomeOptions.map((opt) => (
                <div
                  key={opt.subpath}
                  className="flex items-center justify-between gap-2 rounded border border-border/50 bg-background/60 px-2.5 py-1.5"
                >
                  <span className="truncate font-mono text-xs text-foreground">
                    ~/{opt.subpath}
                  </span>
                  <Switch
                    checked={opt.enabled}
                    disabled={saving}
                    onCheckedChange={(checked) => toggleHomeSubpath(opt.subpath, checked)}
                    aria-label={`Hide ~/${opt.subpath} in Hard mode`}
                  />
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
