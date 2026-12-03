import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'

export type PipelineManagerSection = 'library' | 'requests' | 'recovery'

export function PipelineManagerHeader({
  projectPicker,
  active,
  onSection
}: {
  projectPicker?: ReactNode
  active: PipelineManagerSection
  onSection: (section: PipelineManagerSection) => void
}) {
  const t = useTranslate()
  return (
    <div className="shrink-0 border-b">
      <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <h1 className="text-xl font-semibold">{t('pipelines.page', 'Pipelines')}</h1>
        {projectPicker}
      </header>
      <nav
        aria-label={t('pipelines.pipelineSections', 'Pipeline sections')}
        className="flex flex-wrap gap-1 px-5 pb-2"
      >
        <Button
          variant={active === 'library' ? 'secondary' : 'ghost'}
          aria-current={active === 'library' ? 'page' : undefined}
          onClick={() => onSection('library')}
        >
          {t('pipelines.templates', 'Templates')}
        </Button>
        <Button
          variant={active === 'requests' ? 'secondary' : 'ghost'}
          aria-current={active === 'requests' ? 'page' : undefined}
          onClick={() => onSection('requests')}
        >
          {t('pipelines.decisionsInbox', 'Your decisions')}
        </Button>
        <Button
          variant={active === 'recovery' ? 'secondary' : 'ghost'}
          aria-current={active === 'recovery' ? 'page' : undefined}
          onClick={() => onSection('recovery')}
        >
          {t('pipelines.recovery', 'Recovery')}
        </Button>
      </nav>
    </div>
  )
}
