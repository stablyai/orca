import type { FleetTaskView } from './board-tree-dom-types'

// 血缘 trace：hover/focus 任一节点，其余变暗，只亮 root → … → 该节点 这条链

export function getAncestryChain(element: Element, tasks: FleetTaskView[]): string[] {
  const taskId = element.getAttribute('data-task-id')
  const projectId = element.getAttribute('data-project-id')
  if (taskId) {
    const task = tasks.find((t) => t.id === taskId)
    if (task) {
      if (task.parentTaskId) {
        // 子任务：root, projectId, parentTaskId, taskId
        const parent = tasks.find((t) => t.id === task.parentTaskId)
        if (parent) {
          return ['root', parent.projectId, parent.id, taskId]
        }
      } else {
        // 根任务：root, projectId, taskId
        return ['root', task.projectId, taskId]
      }
    }
  }
  if (projectId) {
    return ['root', projectId]
  }
  return []
}

export type TraceLayers = {
  nodes: NodeListOf<Element>
  edges: NodeListOf<Element>
  rides: NodeListOf<Element>
}

function applyTrace(chain: string[], layers: TraceLayers, tasks: FleetTaskView[]): void {
  // 在链上 = 自己的血缘链是当前链的前缀（root → … → 该节点）。反过来比会把父任务和项目卡一起压暗。
  const onChain = (ids: string[]): boolean => ids.every((id, i) => chain[i] === id)
  // 节点：在链中的保持，其余 dim
  layers.nodes.forEach((node) => {
    node.classList.toggle('dim', !onChain(getAncestryChain(node, tasks)))
  })
  // 边：在链中的保持，其余 dim
  layers.edges.forEach((edge) => {
    const edgeIds = edge.getAttribute('data-ids')?.split(',') ?? []
    edge.classList.toggle('dim', !onChain(edgeIds))
  })
  // 流动点：跟随边
  layers.rides.forEach((ride, i) => {
    const edge = layers.edges[i]
    if (edge) {
      ride.classList.toggle('dim', edge.classList.contains('dim'))
    }
  })
}

function clearTrace(layers: TraceLayers): void {
  layers.nodes.forEach((n) => n.classList.remove('dim'))
  layers.edges.forEach((e) => e.classList.remove('dim'))
  layers.rides.forEach((r) => r.classList.remove('dim'))
}

export function bindTrace(layers: TraceLayers, tasks: FleetTaskView[]): void {
  layers.nodes.forEach((node) => {
    node.addEventListener('mouseenter', () => {
      const chain = getAncestryChain(node, tasks)
      if (chain.length > 0) {
        applyTrace(chain, layers, tasks)
      }
    })
    node.addEventListener('mouseleave', () => {
      clearTrace(layers)
    })
    node.addEventListener('focusin', () => {
      const chain = getAncestryChain(node, tasks)
      if (chain.length > 0) {
        applyTrace(chain, layers, tasks)
      }
    })
    node.addEventListener('focusout', () => {
      clearTrace(layers)
    })
  })
}
