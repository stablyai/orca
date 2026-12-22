/**
 * F-715/F-716/F-717 项目树的 DOM+SVG 渲染器（T-165）。
 *
 * 为什么换 DOM+SVG：
 * - 原型作战地图是 DOM 节点 + SVG 边 + CSS offset-path 流动点，无障碍天然可做（F-721 一次到位）。
 * - 血缘 trace / 单路径下钻 / 汇流母线在 DOM 里比 Canvas 直白得多。
 * - 缩放平移走 CSS transform，保现有手感。
 *
 * 数据面红线：只吃 `projectTree(snapshot, filter)` 的既有投影 + `treeRows` 的既有折叠展开，
 * 不新增请求、不改计数口径。折叠仍是呈现（`treeRows` 只影响行数，不影响任何计数）。
 *
 * 与 Canvas 版的接口契约：
 * - `mountTreeDom(host, snapshot, tree, callbacks, options)` 返回 handle
 * - handle.update(snapshot, tree, collapsed)
 * - handle.setSelected(taskId)
 * - handle.dispose()
 *
 * 布局算法（与原型 tree.js 同构）：
 * - 四档：指挥台 → 项目 → 任务 → 子任务（Q1 拍板：无成员层）
 * - 子行按父节点中心对齐，minX 兜底后整体右移，绝不裁切
 * - fitView：整棵树一次铺开，超出舞台就等比缩小
 *
 * 快照推送只重绘不重建（F-713）：stage / world / 三层容器只建一次，
 * update 只换内容，缩放平移与选中态留在闭包里不弹回原点。
 */

import {
  PROJ_W,
  ROOT_W,
  STATUS_COLORS,
  TASK_H,
  TASK_W,
  Y_PROJ,
  Y_ROOT,
  Y_SUB,
  Y_TASK,
  type FleetSnapshot,
  type ProjectTree,
  type TreeCanvasCallbacks,
  type TreeCanvasCollapse,
  type TreeCanvasHandle,
  type TreeCanvasOptions
} from './board-tree-dom-types'
import { computeLayout, el, svgEl } from './board-tree-dom-layout'
import { mountHostSessionBand } from './board-host-sessions'
import { buildEdges, buildProjectCard, buildRootCard, buildTaskPill } from './board-tree-dom-nodes'
import { TREE_STYLES_BASE } from './board-tree-dom-styles'
import { TREE_STYLES_TASK } from './board-tree-dom-styles-task'
import { bindTrace } from './board-tree-dom-trace'

// 图例（F-720：颜色与 pill 同源于 STATUS_COLORS，不写第二套口径）
const LEGEND = [
  { color: STATUS_COLORS.running, label: '执行中' },
  { color: STATUS_COLORS.pending_approval, label: '待审核' },
  { color: STATUS_COLORS.wait_review, label: '待复审' },
  { color: STATUS_COLORS.queued, label: '排队' },
  { color: STATUS_COLORS.failed, label: '失败' }
]
const LEGEND_DONE = { color: STATUS_COLORS.done, label: '已完成' }

function injectStyles(): void {
  if (document.getElementById('fleet-tree-dom-styles')) {
    return
  }
  const style = document.createElement('style')
  style.id = 'fleet-tree-dom-styles'
  style.textContent = TREE_STYLES_BASE + TREE_STYLES_TASK
  document.head.appendChild(style)
}

export function mountTreeDom(
  host: HTMLElement,
  snapshot: FleetSnapshot,
  tree: ProjectTree,
  callbacks: TreeCanvasCallbacks = {},
  options: TreeCanvasOptions = {}
): TreeCanvasHandle {
  host.innerHTML = ''
  injectStyles()

  const stage = el('div', 'tree-stage')
  stage.setAttribute('data-testid', 'tree-canvas')
  stage.setAttribute('role', 'tree')
  stage.setAttribute('aria-label', '项目树')
  const world = el('div', 'tree-world')
  const nodesLayer = el('div', 'tree-nodes')
  const edgesLayer = svgEl('svg', { class: 'tree-edges' })
  const ridesLayer = el('div', 'tree-rides')

  world.appendChild(edgesLayer)
  world.appendChild(ridesLayer)
  world.appendChild(nodesLayer)
  stage.appendChild(world)

  const legend = el('div', 'tree-legend')
  legend.setAttribute('aria-hidden', 'true')
  // F-724 第 2 轮：带挂在画布**外面**（wrap 的第一格），不叠在舞台里——叠着会盖住 fitView 摆好的
  // 根节点，而带的高度随条数变，画布内塞「让位」逻辑不如让画布自己矮一截。
  const hsMount = el('div', 'tree-hs-mount')
  host.appendChild(hsMount)
  stage.appendChild(legend)
  host.appendChild(stage)
  const refreshHostSessions = mountHostSessionBand(hsMount)

  let viewScale = 1
  let viewX = 0
  let viewY = 0
  let selectedId: string | null = null
  let currentSnapshot = snapshot
  let currentTree = tree
  let showDone = options.showDone ?? false

  function applyView() {
    world.style.transform = `translate(${viewX}px, ${viewY}px) scale(${viewScale})`
  }

  function applySelected() {
    nodesLayer.querySelectorAll('[data-task-id]').forEach((n) => {
      n.classList.toggle('sel', n.getAttribute('data-task-id') === selectedId)
    })
  }

  function render(snap: FleetSnapshot, projTree: ProjectTree, collapsed?: TreeCanvasCollapse) {
    nodesLayer.innerHTML = ''
    edgesLayer.innerHTML = ''
    ridesLayer.innerHTML = ''

    // 图例只列图上真画出来的档：done 默认不上图，开关打开才补一行。
    legend.innerHTML = (showDone ? [...LEGEND, LEGEND_DONE] : LEGEND)
      .map(
        (item) =>
          `<span class="leg"><i class="dot" style="background:${item.color}"></i>${item.label}</span>`
      )
      .join('')

    // F-724 第 2 轮：顶部只读带跟着快照重绘，与 showDone / 折叠都无关（它不是任务节点）。
    refreshHostSessions(snap)

    // Q4：done 默认不上图，只影响画出来的节点；projTree 的计数一字不动。
    const drawn: FleetSnapshot = showDone
      ? snap
      : { ...snap, tasks: snap.tasks.filter((t) => t.status !== 'done') }

    const layout = computeLayout(drawn, projTree, collapsed)
    const {
      worldW,
      worldH,
      shift,
      rootCx,
      projCenters,
      taskCenters,
      subCenters,
      openProjectId,
      openTaskId
    } = layout
    const projects = drawn.projects
    const tasks = drawn.tasks
    const openProject = projects.find((p) => p.id === openProjectId)
    const projectTasks = openProject
      ? tasks.filter((t) => t.projectId === openProject.id && !t.parentTaskId)
      : []
    const openTask = projectTasks.find((t) => t.id === openTaskId)
    const subtasks = openTask ? tasks.filter((t) => t.parentTaskId === openTask.id) : []

    const inFlightCount = tasks.filter((t) => t.status !== 'done').length
    const rootCard = buildRootCard(`${projects.length} 项目 · ${inFlightCount} 条在飞`)
    rootCard.style.left = `${rootCx - ROOT_W / 2 + shift}px`
    rootCard.style.top = `${Y_ROOT}px`
    nodesLayer.appendChild(rootCard)

    projects.forEach((p, i) => {
      const activeCount = tasks.filter((t) => t.projectId === p.id && t.status !== 'done').length
      const meta = `${activeCount} 条在飞 · 名额 ${p.activeIncludingQueued ?? p.active}/${p.limit}`
      const card = buildProjectCard({ id: p.id, name: p.name, meta }, p.id === openProjectId, i)
      card.style.left = `${projCenters[i] - PROJ_W / 2 + shift}px`
      card.style.top = `${Y_PROJ}px`
      if (callbacks.onToggleCollapse) {
        card.addEventListener('click', () => callbacks.onToggleCollapse!('project', p.id))
      }
      nodesLayer.appendChild(card)
    })

    projectTasks.forEach((t, i) => {
      const pill = buildTaskPill(t, t.id === openTaskId, false, callbacks)
      pill.style.left = `${taskCenters[i] - TASK_W / 2 + shift}px`
      pill.style.top = `${Y_TASK}px`
      if (callbacks.onNodeClick) {
        pill.addEventListener('click', () => callbacks.onNodeClick!(t.id))
      }
      if (callbacks.onToggleCollapse && subtasks.length > 0) {
        pill.addEventListener('dblclick', () => callbacks.onToggleCollapse!('task', t.id))
      }
      nodesLayer.appendChild(pill)
    })

    subtasks.forEach((s, i) => {
      const pill = buildTaskPill(s, false, false, callbacks)
      pill.style.left = `${subCenters[i] - TASK_W / 2 + shift}px`
      pill.style.top = `${Y_SUB}px`
      if (callbacks.onNodeClick) {
        pill.addEventListener('click', () => callbacks.onNodeClick!(s.id))
      }
      nodesLayer.appendChild(pill)
    })

    const edges = buildEdges(layout, drawn, projTree)
    edgesLayer.setAttribute('width', String(worldW))
    edgesLayer.setAttribute('height', String(worldH))
    edges.forEach((e, i) => {
      edgesLayer.appendChild(svgEl('path', { d: e.d, class: `edge ${e.kind}`, 'data-ids': e.ids }))
      if (e.kind === 'flow') {
        const dot = el('div', 'ride')
        dot.style.offsetPath = `path('${e.d}')`
        dot.style.animationDelay = `${-(i * 0.37)}s`
        ridesLayer.appendChild(dot)
      }
    })

    const depEdge = edges.find((e) => e.kind === 'dep')
    if (depEdge) {
      const depToId = depEdge.ids.split(',').pop()!
      const depTo = projectTasks.find((t) => t.id === depToId)
      if (depTo) {
        const depToCx = taskCenters[projectTasks.indexOf(depTo)] + shift
        edgesLayer.appendChild(
          svgEl('path', {
            d: `M ${depToCx - 3.5} ${Y_TASK + TASK_H + 7} L ${depToCx} ${Y_TASK + TASK_H + 1} L ${depToCx + 3.5} ${Y_TASK + TASK_H + 7} Z`,
            fill: '#f97316'
          })
        )
      }
    }

    const allNodes = nodesLayer.querySelectorAll('[data-project-id], [data-task-id]')
    bindTrace(
      {
        nodes: allNodes,
        edges: edgesLayer.querySelectorAll('path'),
        rides: ridesLayer.querySelectorAll('.ride')
      },
      tasks
    )

    // 键盘导航（F-721 无障碍）
    allNodes.forEach((node) => {
      node.setAttribute('role', 'treeitem')
      const taskId = node.getAttribute('data-task-id')
      const projectId = node.getAttribute('data-project-id')
      const task = taskId ? tasks.find((t) => t.id === taskId) : undefined
      const project = projectId ? projects.find((p) => p.id === projectId) : undefined
      if (task) {
        node.setAttribute('aria-label', `${task.id} ${task.title}`)
      } else if (project) {
        node.setAttribute('aria-label', project.name)
      }
      node.addEventListener('keydown', (e: Event) => {
        const ke = e as KeyboardEvent
        if (ke.key === 'Enter' || ke.key === ' ') {
          e.preventDefault()
          node.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        }
      })
    })

    world.style.width = `${worldW}px`
    world.style.height = `${worldH}px`
    applySelected()
  }

  function fitView(): boolean {
    const sw = stage.clientWidth
    const sh = stage.clientHeight
    if (sw === 0 || sh === 0) {
      return false
    }
    const worldW = Number.parseFloat(world.style.width)
    const worldH = Number.parseFloat(world.style.height)
    viewScale = Math.min(1, (sw - 24) / worldW, (sh - 24) / worldH)
    viewX = (sw - worldW * viewScale) / 2
    viewY = (sh - worldH * viewScale) / 2
    applyView()
    return true
  }

  render(snapshot, tree, options.collapsed)

  // host 此刻可能还没插入 DOM，尺寸为 0；等下一帧布局完成后再 fit
  if (!fitView()) {
    requestAnimationFrame(() => {
      fitView()
    })
  }

  stage.addEventListener(
    'wheel',
    (e: Event) => {
      const we = e as WheelEvent
      we.preventDefault()
      const rect = stage.getBoundingClientRect()
      const mx = we.clientX - rect.left
      const my = we.clientY - rect.top
      const delta = we.deltaY > 0 ? 0.9 : 1.1
      const newScale = Math.max(0.25, Math.min(3, viewScale * delta))
      const ratio = newScale / viewScale
      viewX = mx - (mx - viewX) * ratio
      viewY = my - (my - viewY) * ratio
      viewScale = newScale
      applyView()
    },
    { passive: false }
  )

  let dragging = false
  let dragStartX = 0
  let dragStartY = 0
  let dragViewX = 0
  let dragViewY = 0
  stage.addEventListener('mousedown', (e: Event) => {
    const me = e as MouseEvent
    if (me.button !== 0) {
      return
    }
    dragging = true
    dragStartX = me.clientX
    dragStartY = me.clientY
    dragViewX = viewX
    dragViewY = viewY
    stage.style.cursor = 'grabbing'
  })
  document.addEventListener('mousemove', (e: Event) => {
    if (!dragging) {
      return
    }
    const me = e as MouseEvent
    viewX = dragViewX + (me.clientX - dragStartX)
    viewY = dragViewY + (me.clientY - dragStartY)
    applyView()
  })
  document.addEventListener('mouseup', () => {
    if (!dragging) {
      return
    }
    dragging = false
    stage.style.cursor = ''
  })

  return {
    update(newSnapshot: FleetSnapshot, newTree: ProjectTree, newOptions?: TreeCanvasOptions) {
      currentSnapshot = newSnapshot
      currentTree = newTree
      if (newOptions?.showDone !== undefined) {
        showDone = newOptions.showDone
      }
      render(newSnapshot, newTree, newOptions?.collapsed)
    },
    setCollapsed(collapsed: TreeCanvasCollapse) {
      render(currentSnapshot, currentTree, collapsed)
    },
    setSelected(taskId: string | null) {
      selectedId = taskId
      applySelected()
    },
    dispose() {
      host.innerHTML = ''
    }
  }
}

// 保持与 Canvas 版同名的导出，board.tsx 只改一行
export { mountTreeDom as mountTreeCanvas }
