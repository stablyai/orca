import { useTranslate } from '@/i18n/use-translate'
import type {
  ExternalUsageOutputFormat,
  ExternalUsageProvider,
  ExternalUsageTestResult
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { USAGE_FORMAT_PRESETS, type ExternalCommandText } from './usage-sources-draft'

export function ExternalCommandFields({
  provider,
  format,
  text,
  fallbackToNative,
  testing,
  testResult,
  onTextChange,
  onOptionsChange,
  onTest
}: {
  provider: ExternalUsageProvider
  format: ExternalUsageOutputFormat
  text: ExternalCommandText
  fallbackToNative: boolean
  testing: boolean
  testResult: ExternalUsageTestResult | null
  onTextChange: (patch: Partial<ExternalCommandText>) => void
  onOptionsChange: (patch: {
    format?: ExternalUsageOutputFormat
    fallbackToNative?: boolean
  }) => void
  onTest: () => void
}): React.JSX.Element {
  const { command, argsText, cacheTtlText } = text
  const t = useTranslate()
  const formatLabels: Record<ExternalUsageOutputFormat, string> = {
    'orca-v1': t('accounts.usageSources.formatOrcaV1', 'Orca JSON (v1)'),
    'ai-usagebar': t('accounts.usageSources.formatAiUsagebar', 'ai-usagebar JSON')
  }
  const formatHints: Record<ExternalUsageOutputFormat, string> = {
    'orca-v1': t(
      'accounts.usageSources.formatOrcaV1Hint',
      'Outputs {"version":1,"entries":[{"provider":"claude","id":"...","session":{"usedPercent":12,"windowMinutes":300}}]}'
    ),
    'ai-usagebar': t(
      'accounts.usageSources.formatAiUsagebarHint',
      'Reads anthropic, openai, and antigravity entries from ai-usagebar usage --json'
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Label className="mr-auto">{t('accounts.usageSources.format', 'Output format')}</Label>
        {(['orca-v1', 'ai-usagebar'] as const).map((presetKey) => (
          <Button
            key={presetKey}
            variant={format === presetKey ? 'default' : 'outline'}
            size="sm"
            onClick={() => {
              const preset = USAGE_FORMAT_PRESETS[presetKey]
              onOptionsChange({ format: presetKey })
              onTextChange({
                command: command || preset.command,
                argsText: argsText || preset.args
              })
            }}
          >
            {formatLabels[presetKey]}
          </Button>
        ))}
      </div>
      <p className="text-settings-detail text-muted-foreground">{formatHints[format]}</p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="ext-usage-command">
            {t('accounts.usageSources.command', 'Executable')}
          </Label>
          <Input
            id="ext-usage-command"
            placeholder={t('accounts.usageSources.commandPlaceholder', 'usage-tool')}
            value={command}
            onChange={(e) => onTextChange({ command: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="ext-usage-args">{t('accounts.usageSources.args', 'Arguments')}</Label>
          <Input
            id="ext-usage-args"
            placeholder={t('accounts.usageSources.argsPlaceholder', 'usage --json')}
            value={argsText}
            onChange={(e) => onTextChange({ argsText: e.target.value })}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <div className="w-36 space-y-1">
          <Label htmlFor="ext-usage-ttl">
            {t('accounts.usageSources.cacheTtl', 'Cache TTL (s)')}
          </Label>
          <Input
            id="ext-usage-ttl"
            type="number"
            min={10}
            max={600}
            value={cacheTtlText}
            onChange={(e) => onTextChange({ cacheTtlText: e.target.value })}
          />
        </div>
        {provider !== 'claude' && (
          <label className="flex items-center gap-2 pb-1.5 text-sm">
            <Switch
              checked={fallbackToNative}
              onCheckedChange={(checked) => onOptionsChange({ fallbackToNative: checked })}
            />
            <span>
              {t('accounts.usageSources.fallbackNative', 'Fallback to native if unavailable')}
            </span>
          </label>
        )}
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={!command.trim() || testing}
          onClick={onTest}
        >
          {testing
            ? t('accounts.usageSources.testing', 'Testing…')
            : t('accounts.usageSources.test', 'Test command')}
        </Button>
      </div>

      {testResult && (
        <div className="rounded-md border border-border bg-muted/40 p-3 text-xs">
          {testResult.ok ? (
            <div className="space-y-1.5">
              <div className="font-medium">
                {t('accounts.usageSources.testOk', '{{value0}} entries in {{value1}} ms', {
                  value0: testResult.entryCount,
                  value1: testResult.durationMs
                })}
              </div>
              {testResult.accountsPreview.map((row) => (
                <div key={row.id} className="flex justify-between gap-2 text-muted-foreground">
                  <span className="truncate">{row.label}</span>
                  <span>
                    {t('accounts.usageSources.previewRow', '{{value0}}{{value1}}{{value2}}', {
                      value0: row.status,
                      value1:
                        row.sessionPercent !== null
                          ? ` · ${t('accounts.usageSources.preview5h', '5h {{value0}}%', { value0: row.sessionPercent })}`
                          : '',
                      value2:
                        row.weeklyPercent !== null
                          ? ` · ${t('accounts.usageSources.preview7d', '7d {{value0}}%', { value0: row.weeklyPercent })}`
                          : ''
                    })}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-destructive">
              {testResult.error ??
                t('accounts.usageSources.desktopOnly', 'External usage commands require desktop.')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
