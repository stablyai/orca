import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  AutomationQueueFlow,
  AutomationQueueStatus
} from '../../../../../shared/automations/queue/automation-queue-types'
import { AutomationQueueView } from './AutomationQueueView'

const NOW = Date.UTC(2026, 11, 1, 18, 52)
const minutesAgo = (minutes: number): number => NOW - minutes * 60_000
const STEP_TITLES = ['Take', 'Reproduce', 'Plan', 'Build', 'Review', 'PR', 'Report']

const running: AutomationQueueFlow = {
  id: 'flow-1',
  kind: 'harness',
  status: 'running',
  label: 'OP-203',
  title: 'Expediente > Medidas: las medidas ocultas al paciente vuelven a salir',
  flowName: 'Ticket automático (Avena PM)',
  worktreeId: 'panel::/work/avena.io-panel/auto-tickets-20261201T1805',
  workspacePath: '…/avena.io-panel/auto-tickets-20261201T1805',
  workspaceName: 'auto-tickets-20261201T1805',
  repoName: 'Panel',
  startedAt: minutesAgo(47),
  endedAt: null,
  steps: STEP_TITLES.map((title, index) => ({
    nodeId: title,
    title,
    state: index === 0 ? 'done' : index === 1 ? 'current' : 'todo',
    startedAt: index < 2 ? minutesAgo(46 - index * 8) : null,
    endedAt: index === 0 ? minutesAgo(38) : null
  })),
  agent: 'claude',
  activity: [
    'Hay cuenta e2e de dev. Instalo dependencias y levanto el panel.',
    'Sondeo la API de dev: getSchema devuelve app.',
    'Guardo una consulta con peso y cintura ocultos y releo el schema…'
  ],
  error: null
}

const status: AutomationQueueStatus = {
  automationId: 'auto-1',
  maxParallelRuns: 2,
  nextRunAt: NOW + 13 * 60_000,
  activeCount: 1,
  running: [running],
  items: [
    {
      id: 'i1',
      label: 'OP-46',
      title: 'No permite agregar consulta: plan pausado con cuenta activa',
      note: 'Paused before · the cause is in the backend',
      repo: 'Backend',
      source: 'resume',
      worktreeId: 'backend::/w/op-46',
      addedAt: 1
    },
    {
      id: 'i2',
      label: 'OP-193',
      title: 'Buscador de recetas: la etiqueta "H plus" sigue sin aparecer',
      note: 'Paused before · out of memory while recording',
      repo: 'Panel',
      source: 'resume',
      addedAt: 2
    },
    {
      id: 'i3',
      label: 'OP-201',
      title: 'App > Ejercicio: elegir kg o lb por ejercicio',
      repo: 'Mobile',
      source: 'todo',
      addedAt: 3
    }
  ],
  finished: [
    {
      ...running,
      id: 'f1',
      status: 'completed',
      label: 'OP-200',
      title: 'PostHog: enviar el sexo del paciente',
      repoName: 'Mobile',
      endedAt: minutesAgo(180),
      steps: []
    },
    {
      ...running,
      id: 'f2',
      status: 'stopped',
      label: 'OP-46',
      title: 'No permite agregar consulta: plan pausado',
      repoName: 'Panel',
      endedAt: minutesAgo(600),
      steps: []
    }
  ]
}

const actions = {
  refresh: () => undefined,
  add: async () => true,
  remove: () => undefined,
  move: () => undefined,
  stopFlow: () => undefined
}

function render() {
  return (
    <div className="flex h-[960px] flex-col bg-background pt-5 text-foreground">
      <AutomationQueueView
        choices={[{ key: 'row-1', name: 'Tickets de Brandon (Avena PM · todos los repos)' }]}
        selectedKey="row-1"
        onSelect={() => undefined}
        automation={{
          name: 'Tickets de Brandon (Avena PM · todos los repos)',
          hostLabel: 'Topoductor',
          scheduleLabel: 'Every hour at :05'
        }}
        status={status}
        loading={false}
        error={null}
        now={NOW}
        parallelPending={false}
        onParallelChange={() => undefined}
        onEditAutomation={() => undefined}
        onOpenWorkspace={() => undefined}
        actions={actions}
      />
    </div>
  )
}

export const queue = defineFixture({ width: 1100, render })

export const flowDetail = defineFixture({
  width: 1100,
  render,
  interact: (frame) => {
    const viewFlow = [...frame.querySelectorAll('button')].find(
      (button) => button.textContent === 'View flow'
    )
    viewFlow?.click()
  }
})
