import React, { memo } from 'react'
import { Code2, LayoutGrid, Play, Redo2, Save, Sparkles, Undo2 } from 'lucide-react'
import type {
  ChartScope,
  ChartShape
} from '../../../../../shared/orchestration/charts/chart-schema'
import { RAIL_PAGE_GUTTER_X } from '@/components/rail-page/RailPage'
import {
  RailPageHeader,
  RailPagePrimaryButton,
  RailPageSecondaryButton
} from '@/components/rail-page/RailPageHeader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { cn } from '@/lib/class-names'

type ChartPageHeaderProps = {
  chartName: string
  isDirty: boolean
  activeShape: ChartShape
  viewMode: 'edit' | 'live'
  yamlOpen: boolean
  canUndo: boolean
  canRedo: boolean
  canSaveProject: boolean
  onClose: () => void
  onChangeName: (name: string) => void
  onChangeShape: (shape: ChartShape) => void
  onConvertShape: () => void
  onChangeViewMode: (mode: 'edit' | 'live') => void
  onToggleYaml: () => void
  onUndo: () => void
  onRedo: () => void
  onAutoLayout: () => void
  onSave: (scope: ChartScope) => void
  onOpenDescribeAi: () => void
  onOpenStartTeam: () => void
}

function ChartPageHeaderInner({
  chartName,
  isDirty,
  activeShape,
  viewMode,
  yamlOpen,
  canUndo,
  canRedo,
  canSaveProject,
  onClose,
  onChangeName,
  onChangeShape,
  onConvertShape,
  onChangeViewMode,
  onToggleYaml,
  onUndo,
  onRedo,
  onAutoLayout,
  onSave,
  onOpenDescribeAi,
  onOpenStartTeam
}: ChartPageHeaderProps): React.JSX.Element {
  const t = useTranslate()
  const isMac = getShortcutPlatform() === 'darwin'
  const isLiveMode = viewMode === 'live'

  return (
    <>
      <RailPageHeader
        title={t('orchestrationCharts.pageTitle', 'Orchestration Charts')}
        close={{
          label: t('orchestrationCharts.close', 'Close Orchestration Charts'),
          tooltip: t('orchestrationCharts.close', 'Close Orchestration Charts'),
          onClose
        }}
        scope={
          <div className="flex min-w-0 items-center gap-2">
            <Input
              aria-label={t('orchestrationCharts.chartNameLabel', 'Chart name')}
              variant="name"
              density="compact"
              value={chartName}
              disabled={isLiveMode}
              onChange={(e) => onChangeName(e.target.value)}
              className="w-44"
            />
            <Badge variant={isDirty ? 'warning' : 'compactSubtle'}>
              {isDirty
                ? t('orchestrationCharts.status.unsaved', 'Unsaved')
                : t('orchestrationCharts.status.saved', 'Saved')}
            </Badge>
          </div>
        }
        actions={
          <div className="flex items-center gap-1.5">
            <Tabs
              value={viewMode}
              onValueChange={(v) => onChangeViewMode(v === 'live' ? 'live' : 'edit')}
            >
              <TabsList size="segmented">
                <TabsTrigger value="edit">{t('orchestrationCharts.mode.edit', 'Edit')}</TabsTrigger>
                <TabsTrigger value="live">
                  {t('orchestrationCharts.mode.live', 'Live Map')}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            {!isLiveMode ? (
              <>
                <RailPageSecondaryButton
                  icon={<Sparkles className="size-3.5" />}
                  label={t('orchestrationCharts.actions.describeAi', 'AI Draft')}
                  aria-label={t('orchestrationCharts.actions.describeAi', 'AI Draft')}
                  onClick={onOpenDescribeAi}
                />
                <RailPagePrimaryButton
                  icon={<Play className="size-3.5" />}
                  label={t('orchestrationCharts.actions.startTeam', 'Start team')}
                  aria-label={t('orchestrationCharts.actions.startTeam', 'Start team')}
                  onClick={onOpenStartTeam}
                />
              </>
            ) : null}
          </div>
        }
      />

      <div
        className={cn(
          'flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-background',
          RAIL_PAGE_GUTTER_X
        )}
      >
        <div className="flex items-center gap-1.5">
          {!isLiveMode ? (
            <>
              <Tabs
                value={activeShape}
                onValueChange={(v) => onChangeShape(v === 'pipeline' ? 'pipeline' : 'hierarchy')}
              >
                <TabsList size="segmented">
                  <TabsTrigger value="hierarchy">
                    {t('orchestrationCharts.shape.hierarchy', 'Hierarchy')}
                  </TabsTrigger>
                  <TabsTrigger value="pipeline">
                    {t('orchestrationCharts.shape.pipeline', 'Pipeline')}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <Button type="button" variant="ghost" size="toolbar" onClick={onConvertShape}>
                {t('orchestrationCharts.actions.convert', 'Convert')}
              </Button>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">
              {t(
                'orchestrationCharts.live.readOnlyHint',
                'Live telemetry overlays status, routing refusals, and quality gates.'
              )}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant={yamlOpen ? 'secondary' : 'outline'}
            size="toolbar"
            aria-label={t('orchestrationCharts.actions.toggleYaml', 'Toggle YAML pane')}
            onClick={onToggleYaml}
          >
            <Code2 className="size-3.5" />
            {t('orchestrationCharts.actions.yaml', 'YAML')}
          </Button>
          {!isLiveMode ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-toolbar"
                disabled={!canUndo}
                aria-label={t('orchestrationCharts.actions.undo', 'Undo')}
                onClick={onUndo}
              >
                <Undo2 className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-toolbar"
                disabled={!canRedo}
                aria-label={t('orchestrationCharts.actions.redo', 'Redo')}
                onClick={onRedo}
              >
                <Redo2 className="size-3.5" />
              </Button>
              <ShortcutKeyCombo size="compact" keys={isMac ? ['⌘', 'Z'] : ['Ctrl', 'Z']} />
              <Button
                type="button"
                variant="ghost"
                size="toolbar"
                aria-label={t('orchestrationCharts.actions.autoLayout', 'Auto-layout')}
                onClick={onAutoLayout}
              >
                <LayoutGrid className="size-3.5" />
                {t('orchestrationCharts.actions.layoutButton', 'Layout')}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <RailPageSecondaryButton
                    icon={<Save className="size-3.5" />}
                    label={t('orchestrationCharts.actions.save', 'Save')}
                    aria-label={t('orchestrationCharts.actions.save', 'Save')}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => onSave('profile')}>
                    {t('orchestrationCharts.actions.saveProfile', 'Save to Profile')}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={!canSaveProject} onSelect={() => onSave('project')}>
                    {t('orchestrationCharts.actions.saveProject', 'Save to Project (.orca YAML)')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : null}
        </div>
      </div>
    </>
  )
}

export const ChartPageHeader = memo(ChartPageHeaderInner)
