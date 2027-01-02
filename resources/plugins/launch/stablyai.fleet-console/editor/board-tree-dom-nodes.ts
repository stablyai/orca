import {
  BUS_PROJ,
  BUS_SUB,
  BUS_TASK,
  PROJ_H,
  ROOT_H,
  TASK_H,
  Y_PROJ,
  Y_ROOT,
  Y_SUB,
  Y_TASK,
  type FleetSnapshot,
  type FleetTaskView,
  type ProjectTree,
  type TreeCanvasCallbacks
} from './board-tree-dom-types'
import { el, formatTokens, type LayoutResult } from './board-tree-dom-layout'

// ── 节点构建 ──

export function buildRootCard(meta: string): HTMLElement {
  const card = el('div', 'root-node')
  card.innerHTML = `
    <div class="root-mark">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <rect x="3" y="3" width="7" height="7" rx="1.5"/>
        <rect x="14" y="3" width="7" height="7" rx="1.5"/>
        <rect x="3" y="14" width="7" height="7" rx="1.5"/>
        <rect x="14" y="14" width="7" height="7" rx="1.5"/>
      </svg>
      <i class="live"></i>
    </div>
    <div class="root-copy">
      <div class="root-title">指挥台</div>
      <div class="root-meta">${meta}</div>
    </div>
  `
  return card
}

export function buildProjectCard(
  project: { id: string; name: string; meta: string },
  isOpen: boolean,
  colorIndex: number
): HTMLElement {
  const card = el('button', `projcard${isOpen ? ' open' : ''}`)
  card.setAttribute('data-project-id', project.id)
  card.setAttribute('tabindex', '0')
  const colors = ['#5e8ca8', '#6e9a7c', '#a98f5e', '#b07882']
  card.innerHTML = `
    <i class="pkey" style="background:${colors[colorIndex % 4]}"></i>
    <span class="pcopy">
      <span class="pname">${project.name}</span>
      <span class="pmeta">${project.meta}</span>
    </span>
    <span class="pexp">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
        <path d="M6 9l6 6 6-6"/>
      </svg>
    </span>
  `
  return card
}

export function buildTaskPill(
  task: FleetTaskView,
  isOpen: boolean,
  isSelected: boolean,
  callbacks: TreeCanvasCallbacks = {}
): HTMLElement {
  const pill = el(
    'button',
    `taskpill p-${task.status}${isOpen ? ' open' : ''}${isSelected ? ' sel' : ''}`
  )
  pill.setAttribute('data-task-id', task.id)
  pill.setAttribute('tabindex', '0')

  const turns = task.usage?.turns ?? 0
  const tokens = task.usage?.tokens
  const agentKind = task.agentKind || '—'
  const depCount = task.dependsOn?.length ?? 0
  const r2Text =
    depCount > 0
      ? `${turns} 轮 · 依赖 0/${depCount}`
      : `${turns} 轮 · ${formatTokens(tokens)} · ${agentKind}`

  // 事件文本（来自 describeEvent callback）
  const eventText = callbacks.describeEvent?.(task) ?? ''

  // 操作按钮（来自 actionSpecsFor callback）
  const specs = callbacks.actionSpecsFor?.(task.status) ?? []

  let actionsHtml = ''
  if (specs.length > 0) {
    const buttons = specs
      .map((spec) => {
        const toneClass =
          spec.tone === 'negative' ? 'act-neg' : spec.tone === 'warning' ? 'act-warn' : ''
        return `<button class="act-btn ${toneClass}" data-action="${spec.id}" title="${spec.label}">${spec.label}</button>`
      })
      .join('')
    actionsHtml = `<div class="acts">${buttons}</div>`
  }

  let eventHtml = ''
  if (eventText) {
    eventHtml = `<div class="evt">${eventText}</div>`
  }

  pill.innerHTML = `
    <div class="r1">
      <span class="tid">${task.id}</span>
      <span class="ti">${task.title}</span>
    </div>
    <div class="r2">
      <span>${r2Text}</span>
    </div>
    ${eventHtml}
    ${actionsHtml}
  `

  // 操作按钮点击事件
  if (specs.length > 0) {
    pill.querySelectorAll('.act-btn').forEach((btn) => {
      btn.addEventListener('click', (e: Event) => {
        e.stopPropagation()
        const actionId = (btn as HTMLElement).getAttribute('data-action')
        if (actionId && callbacks.onAction) {
          callbacks.onAction(task.id, actionId)
        }
      })
    })
  }

  return pill
}

// ── 边构建 ──

export type Edge = {
  d: string
  ids: string
  kind: 'flow' | 'plain' | 'dep'
}

export function buildEdges(
  layout: LayoutResult,
  snapshot: FleetSnapshot,
  _tree: ProjectTree
): Edge[] {
  const edges: Edge[] = []
  const { shift, rootCx, projCenters, taskCenters, subCenters, openProjectId, openTaskId } = layout
  const projects = snapshot.projects
  const tasks = snapshot.tasks
  const openProject = projects.find((p) => p.id === openProjectId)
  const projectTasks = openProject
    ? tasks.filter((t) => t.projectId === openProject.id && !t.parentTaskId)
    : []
  const openTask = projectTasks.find((t) => t.id === openTaskId)
  const subtasks = openTask ? tasks.filter((t) => t.parentTaskId === openTask.id) : []
  const expCx = openProject ? projCenters[projects.indexOf(openProject)] : rootCx
  const expTaskCx = openTask ? taskCenters[projectTasks.indexOf(openTask)] : expCx

  // 根 → 项目
  projects.forEach((p, i) => {
    const cx = projCenters[i] + shift
    const isActive = p.active
    edges.push({
      d: `M ${cx} ${Y_PROJ} L ${cx} ${BUS_PROJ} L ${rootCx + shift} ${BUS_PROJ} L ${rootCx + shift} ${Y_ROOT + ROOT_H}`,
      ids: `root,${p.id}`,
      kind: isActive ? 'flow' : 'plain'
    })
  })

  // 项目 → 任务
  projectTasks.forEach((t, i) => {
    const cx = taskCenters[i] + shift
    const isActive = t.status === 'running'
    edges.push({
      d: `M ${cx} ${Y_TASK} L ${cx} ${BUS_TASK} L ${expCx + shift} ${BUS_TASK} L ${expCx + shift} ${Y_PROJ + PROJ_H}`,
      ids: `root,${openProjectId},${t.id}`,
      kind: isActive ? 'flow' : 'plain'
    })
  })

  // 任务 → 子任务
  subtasks.forEach((s, i) => {
    const cx = subCenters[i] + shift
    const isActive = s.status === 'running'
    edges.push({
      d: `M ${cx} ${Y_SUB} L ${cx} ${BUS_SUB} L ${expTaskCx + shift} ${BUS_SUB} L ${expTaskCx + shift} ${Y_TASK + TASK_H}`,
      ids: `root,${openProjectId},${openTaskId},${s.id}`,
      kind: isActive ? 'flow' : 'plain'
    })
  })

  // 依赖边（两端都在场才画，走底部 U 形外沿）
  const depFrom = subtasks.find((s) => s.dependsOn?.length)
  if (depFrom) {
    const depToId = depFrom.dependsOn![0]
    const depTo = projectTasks.find((t) => t.id === depToId)
    if (depTo) {
      const depFromCx = subCenters[subtasks.indexOf(depFrom)] + shift
      const depToCx = taskCenters[projectTasks.indexOf(depTo)] + shift
      const depY = Y_SUB + TASK_H + 24
      edges.push({
        d: `M ${depFromCx} ${Y_SUB + TASK_H} L ${depFromCx} ${depY} L ${depToCx} ${depY} L ${depToCx} ${Y_TASK + TASK_H + 6}`,
        ids: `root,${openProjectId},${openTaskId},${depFrom.id}`,
        kind: 'dep'
      })
    }
  }

  return edges
}
