import { AlertTriangle, ChevronRight } from 'lucide-react'
import { Trans } from 'react-i18next'
import { ORCA_YAML_TOP_LEVEL_KEYS } from '../../../../../../shared/workspace-setup/orca-yaml-top-level-keys'
import type { OrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { Button } from '../../../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../ui/collapsible'
import { i18n, translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  renderYamlScriptPreview,
  GROUP_SETUP_HOOKS_TEMPLATE,
  type HookYamlPresentation
} from './repository-hook-settings-draft'

const EXAMPLE_TEMPLATE = `scripts:
  setup: |
    pnpm worktree:setup
  archive: |
    echo "Cleaning up before archive"
issueCommand: |
  Complete {{artifact_url}}
reviewCommand: |
  Review {{artifact_url}}`

const YAML_WARNING_CARD_STYLES = {
  card: 'border-amber-500/20 bg-amber-500/5',
  titleClassName: 'text-amber-700 dark:text-amber-300'
}

export type YamlHooksState =
  | 'checking'
  | 'loaded'
  | 'missing'
  | 'invalid'
  | 'update-available'
  | 'error'

function getYamlStateCopy(
  yamlState: Extract<YamlHooksState, 'invalid' | 'update-available' | 'error'>,
  t: Translate = translate
): { heading: string; description: string } {
  switch (yamlState) {
    case 'error':
      return {
        heading: t(
          'worktree.archiveTrust.inspectionFailed',
          "Couldn't load orca.yaml for approval."
        ),
        description: t(
          'worktree.archiveTrust.inspectionFailedDescription',
          'Check that the repository host is reachable and orca.yaml is valid, then try again.'
        )
      }
    case 'update-available':
      return {
        heading: t(
          'auto.components.settings.RepositoryHooksSection.623e0c9f31',
          '`orca.yaml` could not be parsed'
        ),
        description: t(
          'auto.components.settings.RepositoryHooksSection.aba825233f',
          'The file contains configuration keys that this version of Orca does not recognize. You may need to update Orca, or check the file for typos.'
        )
      }
    case 'invalid':
      return {
        heading: t(
          'auto.components.settings.RepositoryHooksSection.623e0c9f31',
          '`orca.yaml` could not be parsed'
        ),
        description: t(
          'auto.components.settings.RepositoryHooksSection.0cc712b823',
          'The core configuration file exists in the repo root, but Orca could not parse the supported hook definitions yet.'
        )
      }
  }
}

function getParseErrorFixes(t: Translate, support: HookYamlPresentation): string[] {
  const keys = ORCA_YAML_TOP_LEVEL_KEYS.map((key) => `\`${key}\``).join(', ')
  return [
    t(
      'auto.components.settings.RepositoryHooksSection.07ba35bc68',
      'Check the indentation under `scripts:`. Hook keys should use two spaces, and command lines should use four.'
    ),
    !support.issueCommand
      ? support.archive
        ? t(
            'settings.groupHooks.supportedArchiveKeys',
            'Supported top-level keys include {{keys}}. Put `setup` and `archive` under `scripts`.',
            { keys }
          )
        : t(
            'settings.groupHooks.supportedKeys',
            'Supported top-level keys include {{keys}}. Put `setup` under `scripts`.',
            { keys }
          )
      : t(
          'auto.components.settings.RepositoryHooksSection.787ca433ef',
          'Supported top-level keys include {{keys}}. Put `setup` and `archive` under `scripts`.',
          { keys }
        ),
    t(
      'auto.components.settings.RepositoryHooksSection.ecc73d9125',
      'Compare your file against the working template below and copy that shape if needed.'
    )
  ]
}

function ExampleTemplateCard({
  template,
  copiedTemplate,
  onCopyTemplate
}: {
  template: string
  copiedTemplate: boolean
  onCopyTemplate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <p className="text-[10px] tracking-[0.18em] text-muted-foreground">
        {t('auto.components.settings.RepositoryHooksSection.175daba180', 'Example')}{' '}
        <code className="rounded bg-muted px-1 py-0.5">
          {t('auto.components.settings.RepositoryHooksSection.39da2ae12f', 'orca.yaml')}
        </code>{' '}
        {t('auto.components.settings.RepositoryHooksSection.95a0411b3e', 'template')}
      </p>
      <div className="relative rounded-lg border border-border/50 bg-background/70">
        <Button
          type="button"
          variant={copiedTemplate ? 'secondary' : 'ghost'}
          size="sm"
          className={`absolute right-2 top-2 z-10 h-6 px-2 text-[11px] ${copiedTemplate ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          onClick={onCopyTemplate}
        >
          {copiedTemplate
            ? t('auto.components.settings.RepositoryHooksSection.3149964b66', 'Copied')
            : t('auto.components.settings.RepositoryHooksSection.da37d6f10e', 'Copy')}
        </Button>
        <pre className="overflow-x-auto whitespace-pre-wrap break-words p-3 pr-16 font-mono text-[11px] leading-5 text-muted-foreground">
          {template}
        </pre>
      </div>
    </div>
  )
}

const YAML_CODE_COMPONENTS = { yaml: <code className="rounded bg-muted px-1 py-0.5 font-normal" /> }

// Healthy states are a plain disclosure row; only problems get a tinted card.
function YamlScriptsDisclosure({
  presentation,
  yamlState,
  yamlHooks,
  copiedTemplate,
  onCopyTemplate
}: {
  presentation: HookYamlPresentation
  yamlState: 'loaded' | 'missing'
  yamlHooks: OrcaHooks | null
  copiedTemplate: boolean
  onCopyTemplate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const loaded = yamlState === 'loaded'
  return (
    <Collapsible>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex items-center gap-1.5 rounded-md text-left text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <span>
                <Trans
                  i18n={i18n}
                  defaults={
                    loaded
                      ? t(
                          'auto.components.settings.RepositoryHooksSection.yamlDetected',
                          '<yaml>orca.yaml</yaml> detected'
                        )
                      : t(
                          'auto.components.settings.RepositoryHooksSection.yamlNotDetected',
                          'No <yaml>orca.yaml</yaml> detected'
                        )
                  }
                  components={YAML_CODE_COMPONENTS}
                />
              </span>
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none in-data-[state=open]:rotate-90" />
            </button>
          </CollapsibleTrigger>
          {loaded ? null : (
            <p className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.settings.RepositoryHooksSection.yamlNotDetectedDescription',
                'Add one to share scripts with your team.'
              )}
            </p>
          )}
        </div>
        {loaded ? null : (
          <Button type="button" variant="outline" size="xs" onClick={onCopyTemplate}>
            {copiedTemplate
              ? t('auto.components.settings.RepositoryHooksSection.3149964b66', 'Copied')
              : t('auto.components.settings.RepositoryHooksSection.copyTemplate', 'Copy template')}
          </Button>
        )}
      </div>
      <CollapsibleContent animation="height">
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-border/50 bg-muted/30 p-3 font-mono text-[11.5px] leading-5 text-foreground">
          {loaded ? renderYamlScriptPreview(yamlHooks, presentation) : presentation.template}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function RepositoryHooksYamlStatus({
  setupOnly = false,
  yamlPresentation,
  yamlState,
  yamlHooks,
  copiedTemplate,
  onCopyTemplate
}: {
  setupOnly?: boolean
  yamlPresentation?: HookYamlPresentation
  yamlState: YamlHooksState
  yamlHooks: OrcaHooks | null
  copiedTemplate: boolean
  onCopyTemplate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const presentation = yamlPresentation ?? {
    template: setupOnly ? GROUP_SETUP_HOOKS_TEMPLATE : EXAMPLE_TEMPLATE,
    archive: !setupOnly,
    issueCommand: !setupOnly
  }
  if (yamlState === 'checking') {
    return (
      <p className="text-sm font-medium text-muted-foreground">
        {t('auto.components.settings.RepositoryHooksSection.673a7fd10e', 'Checking...')}
      </p>
    )
  }
  if (yamlState === 'loaded' || yamlState === 'missing') {
    return (
      <YamlScriptsDisclosure
        presentation={presentation}
        yamlState={yamlState}
        yamlHooks={yamlHooks}
        copiedTemplate={copiedTemplate}
        onCopyTemplate={onCopyTemplate}
      />
    )
  }
  const copy = getYamlStateCopy(yamlState, t)
  const parseErrorFixes = getParseErrorFixes(t, presentation)
  return (
    <div className={`space-y-3 rounded-xl border p-3 ${YAML_WARNING_CARD_STYLES.card}`}>
      <div className="space-y-1">
        <p className={`text-sm font-medium ${YAML_WARNING_CARD_STYLES.titleClassName}`}>
          {copy.heading}
        </p>
        <p className="text-xs text-muted-foreground">{copy.description}</p>
      </div>
      {yamlState === 'invalid' ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-lg border border-amber-500/20 bg-background/60 p-3">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-300" />
            <div className="space-y-2 text-xs text-muted-foreground">
              <p>
                {!presentation.issueCommand
                  ? presentation.archive
                    ? t(
                        'settings.groupHooks.invalidArchive',
                        'The file is present, but Orca could not find a valid setup or archive script.'
                      )
                    : t(
                        'settings.groupHooks.invalidSetup',
                        'The file is present, but Orca could not find a valid setup script.'
                      )
                  : t(
                      'auto.components.settings.RepositoryHooksSection.noValidDefinitions',
                      'The file is present, but Orca could not find valid `scripts`, `issueCommand`, or `reviewCommand` definitions.'
                    )}
              </p>
              <ol className="space-y-1.5 pl-4 text-[11.5px]">
                {parseErrorFixes.map((fix) => (
                  <li key={fix} className="list-decimal leading-5">
                    {fix}
                  </li>
                ))}
              </ol>
            </div>
          </div>
          <ExampleTemplateCard
            template={presentation.template}
            copiedTemplate={copiedTemplate}
            onCopyTemplate={onCopyTemplate}
          />
        </div>
      ) : yamlState === 'update-available' ? (
        <ExampleTemplateCard
          template={presentation.template}
          copiedTemplate={copiedTemplate}
          onCopyTemplate={onCopyTemplate}
        />
      ) : null}
    </div>
  )
}
