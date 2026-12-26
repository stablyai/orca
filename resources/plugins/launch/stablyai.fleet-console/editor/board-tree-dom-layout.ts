import {
  GAP_P,
  GAP_T,
  PROJ_W,
  ROOT_W,
  TASK_H,
  TASK_W,
  Y_SUB,
  type FleetSnapshot,
  type ProjectTree,
  type TreeCanvasCollapse
} from './board-tree-dom-types'

// ── 工具函数 ──

/**
 * createElement + 可选 class / 属性。全板面只有这一份 DOM 底座（board.tsx 与它拆出去的兄弟模块
 * 共用），worker 来的文本一律 textContent，禁止 innerHTML。
 * 标签名写成字面量时返回精确元素类型（`el('input', ...)` 才是 HTMLInputElement），
 * 动态标签退回 HTMLElement。
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  attrs?: Record<string, string>
): HTMLElementTagNameMap[K]
export function el(tag: string, className?: string, attrs?: Record<string, string>): HTMLElement
export function el(tag: string, className?: string, attrs?: Record<string, string>): HTMLElement {
  const node = document.createElement(tag)
  if (className) {
    node.className = className
  }
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v)
    }
  }
  return node
}

/** data-testid 标记（测试断言与无障碍定位用）。 */
export function withTestId<T extends HTMLElement>(node: T, id: string): T {
  node.setAttribute('data-testid', id)
  return node
}

export function svgEl(tag: string, attrs?: Record<string, string>): SVGElement {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v)
    }
  }
  return node
}

export function formatTokens(n?: number): string {
  if (n === undefined || n === null) {
    return '—'
  }
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1)}k`
  }
  return String(n)
}

// ── 布局计算（与原型 tree.js 同构）──

export type LayoutResult = {
  worldW: number
  worldH: number
  shift: number
  rootCx: number
  projCenters: number[]
  taskCenters: number[]
  subCenters: number[]
  openProjectId: string | null
  openTaskId: string | null
}

export function computeLayout(
  snapshot: FleetSnapshot,
  _tree: ProjectTree,
  collapsed?: TreeCanvasCollapse
): LayoutResult {
  const projects = snapshot.projects
  const tasks = snapshot.tasks

  // 找到展开的项目和任务（单路径下钻）
  const openProjectId = projects.find((p) => !collapsed?.projects?.includes(p.id))?.id ?? null
  const openProject = projects.find((p) => p.id === openProjectId)
  const projectTasks = openProject
    ? tasks.filter((t) => t.projectId === openProject.id && !t.parentTaskId)
    : []
  const openTaskId = projectTasks.find((t) => !collapsed?.tasks?.includes(t.id))?.id ?? null
  const openTask = projectTasks.find((t) => t.id === openTaskId)
  const subtasks = openTask ? tasks.filter((t) => t.parentTaskId === openTask.id) : []

  // 项目行
  const projRowW = projects.length * PROJ_W + (projects.length - 1) * GAP_P
  const projCenters = projects.map((_, i) => i * (PROJ_W + GAP_P) + PROJ_W / 2)
  const rootCx = projRowW / 2
  const expCx = openProject ? projCenters[projects.indexOf(openProject)] : rootCx

  // 任务行（按展开项目中心对齐）
  const taskRowW = projectTasks.length * TASK_W + (projectTasks.length - 1) * GAP_T
  const taskCenters = projectTasks.map(
    (_, i) => expCx - taskRowW / 2 + i * (TASK_W + GAP_T) + TASK_W / 2
  )
  const expTaskCx = openTask ? taskCenters[projectTasks.indexOf(openTask)] : expCx

  // 子任务行（按展开任务中心对齐）
  const subRowW = subtasks.length * TASK_W + (subtasks.length - 1) * GAP_T
  const subCenters = subtasks.map(
    (_, i) => expTaskCx - subRowW / 2 + i * (TASK_W + GAP_T) + TASK_W / 2
  )

  // minX 兜底
  const minX = Math.min(
    0,
    rootCx - ROOT_W / 2,
    ...projCenters.map((c) => c - PROJ_W / 2),
    ...taskCenters.map((c) => c - TASK_W / 2),
    ...subCenters.map((c) => c - TASK_W / 2)
  )
  const maxX = Math.max(
    projRowW,
    rootCx + ROOT_W / 2,
    ...taskCenters.map((c) => c + TASK_W / 2),
    ...subCenters.map((c) => c + TASK_W / 2)
  )
  const shift = 40 - minX
  const worldW = maxX + shift + 40
  const worldH = Y_SUB + TASK_H + 40

  return {
    worldW,
    worldH,
    shift,
    rootCx,
    projCenters,
    taskCenters,
    subCenters,
    openProjectId,
    openTaskId
  }
}
