// 任务 pill / 边 / 流动点 / 图例 / trace 样式

import { STATUS_COLORS } from './board-tree-dom-types'

// F-720：pill 的状态色从 STATUS_COLORS 生成，图例读同一份常量，不写第二套口径。
const PILL_STATUS_RULES = Object.entries(STATUS_COLORS)
  .map(([status, color]) => `.taskpill.p-${status}::before { background: ${color}; }`)
  .join('\n  ')

export const TREE_STYLES_TASK = `
  .taskpill {
    position: absolute;
    width: 200px;
    height: 44px;
    padding: 6px 8px 5px 12px;
    border: 1px solid var(--tree-line);
    border-radius: 4px;
    background: var(--tree-card);
    z-index: 2;
    text-align: left;
    cursor: pointer;
    color: var(--tree-ink);
    font-family: inherit;
    font-size: inherit;
  }
  .taskpill::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 3px;
    border-radius: 4px 0 0 4px;
    background: ${STATUS_COLORS.queued};
  }
  ${PILL_STATUS_RULES}
  .taskpill.sel {
    outline: 1px solid #60a5fa;
    outline-offset: 2px;
  }
  .taskpill.open {
    border-color: var(--tree-line-strong);
  }
  .taskpill .r1 {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
    line-height: 18px;
  }
  .taskpill .tid {
    font: 11px ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    color: var(--tree-ink-dim);
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  .taskpill .ti {
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .taskpill .r2 {
    display: flex;
    gap: 8px;
    font: 11px ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    color: var(--tree-ink-dim);
    margin-top: 1px;
    line-height: 14px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .taskpill .r2 .dep {
    color: #f97316;
  }
  .taskpill .evt {
    font-size: 11px;
    color: var(--tree-ink-dim);
    margin-top: 2px;
    line-height: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .taskpill .acts {
    display: flex;
    gap: 4px;
    margin-top: 3px;
  }
  .taskpill .act-btn {
    font: 10px/1 ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    padding: 2px 6px;
    border: 1px solid var(--tree-line);
    border-radius: 3px;
    background: var(--tree-raised);
    color: var(--tree-ink-soft);
    cursor: pointer;
    white-space: nowrap;
  }
  .taskpill .act-btn:hover {
    background: var(--tree-hover);
    border-color: var(--tree-line-strong);
  }
  .taskpill .act-btn.act-neg {
    border-color: #e40014;
    color: #e40014;
  }
  .taskpill .act-btn.act-neg:hover {
    background: #e4001420;
  }
  .taskpill .act-btn.act-warn {
    border-color: #f97316;
    color: #f97316;
  }
  .taskpill .act-btn.act-warn:hover {
    background: #f9731620;
  }
  .edge {
    fill: none;
    stroke: var(--tree-line);
    stroke-width: 1;
  }
  .edge.flow {
    stroke: #facc15;
    stroke-dasharray: 6 6;
    animation: tree-dash 1200ms linear infinite;
  }
  .edge.dep {
    stroke: #f97316;
    stroke-dasharray: 4 3;
  }
  .edge.trace {
    stroke-width: 1.5;
  }
  .tree-world .dim {
    opacity: 0.16;
  }
  @keyframes tree-dash {
    to { stroke-dashoffset: -12; }
  }
  .ride {
    position: absolute;
    left: 0;
    top: 0;
    width: 5px;
    height: 5px;
    margin: -2.5px 0 0 -2.5px;
    border-radius: 50%;
    background: #facc15;
    animation: tree-ride 1200ms linear infinite;
  }
  @keyframes tree-ride {
    from { offset-distance: 0%; }
    to { offset-distance: 100%; }
  }
  .tree-legend {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 8px;
    display: flex;
    gap: 14px;
    font: 11px/1 ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    color: var(--tree-ink-dim);
    z-index: 10;
    pointer-events: none;
  }
  .tree-legend .leg {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .tree-legend .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: none;
  }
`
