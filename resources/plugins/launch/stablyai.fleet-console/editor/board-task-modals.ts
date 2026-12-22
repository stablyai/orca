/**
 * F-726 第 3 轮 §2.2：新任务弹层与智能派发弹层从 editor/board.tsx 的 mountBoard 闭包里逐字搬出来
 * （逐字证明见 board-task-modals.test.ts 的 LOGIC + COPY 双哈希断言）。写法照第 2 轮
 * board-token-modal.ts：快照与 deps 用解构写进形参、**快照字段名 = 闭包变量名**，于是函数体除了
 * 下面那一条接缝外一个字节都不必改。
 *
 * 唯一的接缝是派发草稿的写回：`dispatchText = input.value` → `setDispatchText(input.value)`。
 * 草稿的权威副本仍在 board.tsx 的 mount 闭包里，本模块每次渲染现取现传、写回交给 deps。
 * 建单表单没有这种接缝：modalForm 是**对象引用**，正文里的 `modalForm.title = …` 一类属性写
 * 直接落回闭包那份，改的只是引用指向，从不重新绑定 board.tsx 的那个 let。
 *
 * TaskForm 跟着搬而不是复制（第 2 轮 WhyViewState 的同款处理）：无状态闸不许本模块 import
 * './board'，留一份副本就会漂；board.tsx 反过来 import 它，弹层状态本身仍全在 mount 闭包里。
 *
 * F-718 / F-712 口径：本模块只产 DOM。校验、提交、幂等键、pending_approval 门控提示、
 * fleet.createTask 的入参组装一律留在 board.tsx，这里一个都不碰；AGENT_KIND_OPTIONS 由 deps
 * 现取现传，不给草案加任何字段。
 */
import { el, withTestId } from './board-tree-dom-layout'

/** 一次渲染的新任务弹层读数快照——八个字段全是 board.tsx 闭包里的只读值。 */
export type NewTaskModalSnapshot = {
  snapshot: FleetSnapshot | null
  modalForm: TaskForm
  splitPlan: TaskForm[]
  splitIndex: number
  modalError: string | null
  creating: boolean
  modalNote: { text: string; warn: boolean } | null
  AGENT_KIND_OPTIONS: readonly { value: string; label: string }[]
}

/** 弹层要回调的四个动作 + 一次全量重绘，全由 board.tsx 注入（submitNewTask 是写侧，留在那边）。 */
export type NewTaskModalDeps = {
  closeNewTaskModal: () => void
  splitRelationText: (form: TaskForm) => string
  gotoSplitItem: (index: number) => void
  submitNewTask: () => Promise<void>
  render: () => void
}

/** 一次渲染的派发弹层读数快照。 */
export type DispatchModalSnapshot = {
  dispatchText: string
  dispatchThinking: boolean
  dispatchNote: string | null
}

/** 派发弹层的动作与那一条草稿写回接缝。 */
export type DispatchModalDeps = {
  closeDispatchModal: () => void
  submitDispatch: () => Promise<void>
  setDispatchText: (value: string) => void
}

/**
 * 建单弹层的一份表单值。F-723 拆单时它同时是拆单计划里的一项（同一个对象引用，输入直接
 * 写回计划），所以后四个字段是计划专用的：
 * - `parentIndex` / `dependsOn`：本清单内的**下标**边。worker 已按创建顺序排好，二者必然
 *   指向更早的位置；面板顺着数组发 createTask，把返回的真 id 记到下标上再换成
 *   `parentTaskId` / `dependsOn` 发出去。
 * - `skipped`：用户在这张上点了「跳过」。它不进请求，只让下游对它的边落空（父没了就成根任务）。
 * - `taskId`：已经建出来的真 id。中途失败后重试靠它跳过已建项，不让同一张单变成两张。
 */
export type TaskForm = {
  title: string
  prompt: string
  projectId: string
  agentKind: string
  briefPath: string
  timeoutSec: string
  maxTurns: string
  budgetUsd: string
  parentIndex?: number
  dependsOn?: number[]
  skipped?: boolean
  taskId?: string
}

/**
 * 新建任务模态（复用抽屉的 overlay/scrim 模式）：字段值写回闭包 modalForm，重绘后恢复，
 * 观察者轮询推送不会清空正在输入的表单。
 */
export const buildNewTaskModal = (
  {
    snapshot,
    modalForm,
    splitPlan,
    splitIndex,
    modalError,
    creating,
    modalNote,
    AGENT_KIND_OPTIONS
  }: NewTaskModalSnapshot,
  { closeNewTaskModal, splitRelationText, gotoSplitItem, submitNewTask, render }: NewTaskModalDeps
): HTMLElement => {
  const layer = withTestId(el('div', 'modal-layer'), 'modal-layer')
  layer.setAttribute('role', 'presentation')
  layer.addEventListener('click', closeNewTaskModal)

  const modal = withTestId(el('div', 'modal'), 'new-task-modal')
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-label', splitPlan.length > 1 ? '智能拆单' : '新建任务')
  modal.addEventListener('click', (event) => event.stopPropagation())
  layer.appendChild(modal)

  const head = el('div', 'modal-head')
  head.textContent = splitPlan.length > 1 ? '智能拆单' : '新建任务'
  modal.appendChild(head)

  // F-723：拆单时在表单上方加一行翻页。点圆点直接跳，「跳过这张」让这一项不发，
  // 下游对它的边到派发时取不到 id 就落空（父没了就成根任务）——不做静默补边。
  if (splitPlan.length > 1) {
    const nav = withTestId(el('div', 'split-nav'), 'split-nav')
    const prev = withTestId(el('button', 'btn ghost'), 'split-prev')
    prev.setAttribute('type', 'button')
    prev.textContent = '‹'
    prev.disabled = splitIndex === 0
    prev.addEventListener('click', () => gotoSplitItem(splitIndex - 1))
    const next = withTestId(el('button', 'btn ghost'), 'split-next')
    next.setAttribute('type', 'button')
    next.textContent = '›'
    next.disabled = splitIndex === splitPlan.length - 1
    next.addEventListener('click', () => gotoSplitItem(splitIndex + 1))
    const counter = withTestId(el('span', 'split-count'), 'split-count')
    counter.textContent = `第 ${splitIndex + 1}/${splitPlan.length} 张`
    const rel = withTestId(el('span', 'split-rel'), 'split-rel')
    rel.textContent = splitRelationText(modalForm)
    const skip = withTestId(el('button', 'btn ghost split-item'), 'split-skip')
    skip.setAttribute('type', 'button')
    skip.setAttribute('aria-pressed', modalForm.skipped === true ? 'true' : 'false')
    skip.textContent = modalForm.skipped === true ? '已跳过' : '跳过这张'
    skip.addEventListener('click', () => {
      modalForm.skipped = modalForm.skipped !== true
      render()
    })
    nav.appendChild(prev)
    nav.appendChild(counter)
    splitPlan.forEach((item, i) => {
      const dot = withTestId(el('button', 'split-dot'), `split-jump-${i + 1}`)
      dot.setAttribute('type', 'button')
      dot.setAttribute('aria-label', `第 ${i + 1} 张：${item.title || '未命名'}`)
      if (i === splitIndex) {dot.classList.add('cur')}
      if (typeof item.taskId === 'string') {dot.classList.add('made')}
      else if (item.skipped === true) {dot.classList.add('skip')}
      dot.addEventListener('click', () => gotoSplitItem(i))
      nav.appendChild(dot)
    })
    nav.appendChild(rel)
    nav.appendChild(next)
    nav.appendChild(skip)
    modal.appendChild(nav)
  }

  const body = el('div', 'modal-body')

  // F-712：草案是预填进来的，用户得知道这些字是「理解」出来的、需要复核；降级时这条位子是「请手填」。
  if (modalNote !== null) {
    const noteEl = withTestId(
      el('div', modalNote.warn ? 'modal-note warn' : 'modal-note'),
      'new-task-note'
    )
    if (modalNote.warn) {noteEl.setAttribute('role', 'alert')}
    noteEl.textContent = modalNote.text
    body.appendChild(noteEl)
  }

  const field = (labelText: string): { wrap: HTMLElement; controls: HTMLElement } => {
    const wrap = el('label', 'field')
    const label = el('span')
    label.textContent = labelText
    wrap.appendChild(label)
    body.appendChild(wrap)
    return { wrap, controls: wrap }
  }

  const titleField = field('标题（1..200 字符）')
  const title = withTestId(el('input'), 'new-task-title')
  title.setAttribute('placeholder', '一句话说清要修什么')
  title.setAttribute('aria-label', '任务标题')
  title.value = modalForm.title
  title.addEventListener('input', () => {
    modalForm.title = title.value
  })
  titleField.controls.appendChild(title)

  const promptField = field('任务说明 prompt（发给 agent 的首条消息）')
  const prompt = withTestId(el('textarea'), 'new-task-prompt')
  prompt.setAttribute('placeholder', '目标、约束、验收标准…')
  prompt.setAttribute('aria-label', '任务说明 prompt')
  prompt.value = modalForm.prompt
  prompt.addEventListener('input', () => {
    modalForm.prompt = prompt.value
  })
  promptField.controls.appendChild(prompt)

  // F-101：只收路径，正文由 worker 读盘并进 prompt（≤64KiB，超限/不存在在 worker 侧报错）。
  const briefField = field('brief 文件（可选，项目内相对路径或绝对路径）')
  const brief = withTestId(el('input'), 'new-task-brief')
  brief.setAttribute('placeholder', 'docs/briefs/issue-42.md')
  brief.setAttribute('aria-label', 'brief 文件路径')
  brief.value = modalForm.briefPath
  brief.addEventListener('input', () => {
    modalForm.briefPath = brief.value
  })
  briefField.controls.appendChild(brief)

  const projectField = field('项目（agent 会在这个项目里建 worktree）')
  const project = withTestId(el('select'), 'new-task-project')
  project.setAttribute('aria-label', '项目')
  for (const p of Array.isArray(snapshot?.projects) ? snapshot.projects : []) {
    if (typeof p?.id !== 'string') {continue}
    const option = document.createElement('option')
    option.value = p.id
    option.textContent = p.name ?? p.id
    project.appendChild(option)
  }
  project.value = modalForm.projectId
  // 快照变化导致选项丢失时 value 会回落为空：保底写回状态，提交校验再兜底。
  if (project.value !== modalForm.projectId) {modalForm.projectId = project.value}
  project.addEventListener('change', () => {
    modalForm.projectId = project.value
  })
  projectField.controls.appendChild(project)

  const agentField = field('智能体')
  const agent = withTestId(el('select'), 'new-task-agent')
  agent.setAttribute('aria-label', '智能体')
  for (const option_spec of AGENT_KIND_OPTIONS) {
    const option = document.createElement('option')
    option.value = option_spec.value
    option.textContent = option_spec.label
    agent.appendChild(option)
  }
  agent.value = modalForm.agentKind
  agent.addEventListener('change', () => {
    modalForm.agentKind = agent.value
  })
  agentField.controls.appendChild(agent)

  // F-101 的「预算、超时」表单面：留空就不发字段，落回 worker 侧默认（超时 1800s；无头回合上限 200，TUI 无上限；预算仅记账）。
  const numberField = (
    labelText: string,
    key: 'timeoutSec' | 'maxTurns' | 'budgetUsd',
    placeholder: string,
    step: string
  ): void => {
    const wrap = field(labelText)
    const input = withTestId(el('input'), `new-task-${key}`)
    input.setAttribute('type', 'number')
    input.setAttribute('inputmode', 'decimal')
    input.setAttribute('min', '0')
    input.setAttribute('step', step)
    input.setAttribute('placeholder', placeholder)
    input.value = modalForm[key]
    input.addEventListener('input', () => {
      modalForm[key] = input.value
    })
    wrap.controls.appendChild(input)
  }
  numberField('超时秒数（留空默认 1800）', 'timeoutSec', '1800', '1')
  numberField('回合上限（无头留空默认 200，TUI 留空不限制）', 'maxTurns', '200', '1')
  // 预算无执行者：budget_usd 仅落库记账（无预算闸/告警），USD 成本通道缺失见 requirement-audit-1xx-3xx.md F-303。
  numberField('预算 USD（仅记录，暂不拦截）', 'budgetUsd', '2.5', '0.1')

  if (modalError !== null) {
    const alertEl = withTestId(el('div', 'action-error'), 'new-task-error')
    alertEl.setAttribute('role', 'alert')
    alertEl.textContent = modalError
    body.appendChild(alertEl)
  }
  modal.appendChild(body)

  const foot = el('div', 'modal-foot')
  const cancel = withTestId(el('button', 'btn ghost'), 'new-task-cancel')
  cancel.setAttribute('type', 'button')
  cancel.textContent = '取消'
  cancel.addEventListener('click', closeNewTaskModal)
  foot.appendChild(cancel)
  const submit = withTestId(el('button', 'btn primary'), 'new-task-submit')
  submit.setAttribute('type', 'button')
  const pending = splitPlan.filter((item) => item.skipped !== true).length
  submit.textContent = creating ? '创建中…' : splitPlan.length > 1 ? `创建 ${pending} 张` : '创建'
  submit.addEventListener('click', () => void submitNewTask())
  foot.appendChild(submit)
  modal.appendChild(foot)

  return layer
}

/** 智能派发的轻输入弹层：一个框 + 两颗钮，刻意不复用建单表单——它只负责「把话说出来」。 */
export const buildDispatchModal = (
  { dispatchText, dispatchThinking, dispatchNote }: DispatchModalSnapshot,
  { closeDispatchModal, submitDispatch, setDispatchText }: DispatchModalDeps
): HTMLElement => {
  const layer = withTestId(el('div', 'modal-layer'), 'smart-dispatch-layer')
  layer.setAttribute('role', 'presentation')
  layer.addEventListener('click', closeDispatchModal)

  const modal = withTestId(el('div', 'modal dispatch-modal'), 'smart-dispatch-modal')
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-label', '智能派发')
  if (dispatchThinking) {modal.setAttribute('aria-busy', 'true')}
  modal.addEventListener('click', (event) => event.stopPropagation())
  layer.appendChild(modal)

  const head = el('div', 'modal-head')
  head.textContent = '智能派发'
  modal.appendChild(head)

  const body = el('div', 'modal-body')
  const wrap = el('label', 'field')
  const label = el('span')
  label.textContent = '一句话说清要做什么'
  wrap.appendChild(label)
  const input = withTestId(el('textarea'), 'smart-dispatch-input')
  input.setAttribute('placeholder', '例：导航栏一收窄就闪，帮我修掉，别动布局 token')
  input.setAttribute('aria-label', '要派发的话')
  input.value = dispatchText
  input.addEventListener('input', () => {
    setDispatchText(input.value)
  })
  wrap.appendChild(input)
  body.appendChild(wrap)

  const hint = el('div', 'dispatch-hint')
  hint.textContent =
    '产物只是草案：一句话能拆成多张（父子与先后由智能体判断）。确认后仍逐张走「新建任务」的校验与审批门控，不会直接派发。'
  body.appendChild(hint)

  if (dispatchNote !== null) {
    const noteEl = withTestId(el('div', 'modal-note warn'), 'smart-dispatch-note')
    noteEl.setAttribute('role', 'alert')
    noteEl.textContent = dispatchNote
    body.appendChild(noteEl)
  }
  modal.appendChild(body)

  const foot = el('div', 'modal-foot')
  const cancel = withTestId(el('button', 'btn ghost'), 'smart-dispatch-cancel')
  cancel.setAttribute('type', 'button')
  cancel.textContent = '取消'
  cancel.addEventListener('click', closeDispatchModal)
  foot.appendChild(cancel)
  const submit = withTestId(el('button', 'btn primary'), 'smart-dispatch-submit')
  submit.setAttribute('type', 'button')
  submit.textContent = dispatchThinking ? '理解中…' : '生成草案'
  submit.addEventListener('click', () => void submitDispatch())
  foot.appendChild(submit)
  modal.appendChild(foot)

  return layer
}
