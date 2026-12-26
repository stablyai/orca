// 舞台 / 世界层 / 根卡 / 项目卡样式
//
// 配色口径与 board.tsx 一致：表面 / 文字 / 边框走 `--orca-*` 宿主 token（带深色回退），
// 状态色保持硬编码——同一个任务在泳道和树里不能是两个颜色，语义色不该跟着主题变。
// 本文件的 token 层只定义一次（`.tree-stage`），下面的规则一律引用它。

export const TREE_STYLES_BASE = `
  .tree-stage {
    --tree-bg: var(--orca-background, #0a0a0a);
    --tree-card: var(--orca-card, #171717);
    --tree-raised: var(--orca-muted, #262626);
    --tree-hover: color-mix(in srgb, var(--orca-foreground, #f0f0f0) 12%, var(--orca-muted, #262626));
    --tree-ink: var(--orca-foreground, #f0f0f0);
    --tree-ink-soft: color-mix(in srgb, var(--orca-foreground, #f0f0f0) 82%, var(--orca-card, #171717));
    --tree-ink-dim: var(--orca-muted-foreground, #8a8c92);
    --tree-line: var(--orca-border, rgb(255 255 255 / 0.09));
    --tree-line-strong: color-mix(in srgb, var(--orca-foreground, #f0f0f0) 16%, transparent);
    --tree-dot: color-mix(in srgb, var(--orca-foreground, #f0f0f0) 4.5%, transparent);
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    border-radius: 8px;
    border: 1px solid var(--tree-line);
    background: var(--tree-bg);
    background-image: radial-gradient(var(--tree-dot) 1px, transparent 1px);
    background-size: 24px 24px;
  }
  .tree-world {
    position: absolute;
    left: 0;
    top: 0;
    transform-origin: 0 0;
  }
  .tree-nodes, .tree-rides {
    position: absolute;
    left: 0;
    top: 0;
  }
  .tree-edges {
    position: absolute;
    left: 0;
    top: 0;
    overflow: visible;
  }
  .root-node {
    position: absolute;
    width: 200px;
    height: 80px;
    padding: 0 14px;
    border: 1px solid var(--tree-line);
    border-radius: 6px;
    background: var(--tree-card);
    display: flex;
    align-items: center;
    gap: 12px;
    z-index: 3;
  }
  .root-node::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 1px;
    background: #facc15;
    border-radius: 6px 6px 0 0;
  }
  .root-mark {
    width: 48px;
    height: 48px;
    border-radius: 6px;
    background: var(--tree-raised);
    border: 1px solid var(--tree-line);
    display: grid;
    place-items: center;
    color: #facc15;
    position: relative;
    flex: none;
  }
  .root-mark .live {
    position: absolute;
    right: -3px;
    top: -3px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #16a34a;
    outline: 2px solid var(--tree-bg);
  }
  .root-copy {
    min-width: 0;
  }
  .root-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--tree-ink);
  }
  .root-meta {
    font-size: 11px;
    color: var(--tree-ink-dim);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }
  .projcard {
    position: absolute;
    width: 190px;
    height: 64px;
    padding: 0 10px;
    border: 1px solid var(--tree-line);
    border-radius: 4px;
    background: var(--tree-card);
    display: flex;
    align-items: center;
    gap: 8px;
    z-index: 2;
    text-align: left;
    cursor: pointer;
    color: var(--tree-ink);
    font-family: inherit;
    font-size: inherit;
  }
  .projcard.open {
    border-color: var(--tree-line-strong);
  }
  .projcard.open::after {
    content: '';
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 0;
    height: 1px;
    background: #facc15;
  }
  .projcard .pkey {
    width: 3px;
    height: 28px;
    border-radius: 1px;
    flex: none;
  }
  .projcard .pcopy {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .projcard .pname {
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .projcard .pmeta {
    font-size: 11px;
    color: var(--tree-ink-dim);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }
  .projcard .pexp {
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    color: var(--tree-ink-dim);
    flex: none;
  }
  .projcard.open .pexp {
    color: #facc15;
  }
  .projcard.open .pexp svg {
    transform: rotate(180deg);
  }
  /* F-724 第 2 轮：画布顶部的宿主活跃会话带（只读）。配色全部走上面那层 --tree-* 中性 token，
     与状态色无关，所以本块一个新色值都没有。 */
  .tree-hs-mount {
    flex: none;
    max-height: 46%;
    overflow: auto;
    padding: 8px 12px 0;
  }
  .tree-hs-mount:empty {
    display: none;
  }
  /* 带占了 wrap 的第一格：画布让出高度，不许被带盖住。 */
  .tree-canvas-wrap > .tree-stage {
    flex: 1 1 auto;
    min-height: 0;
    height: auto;
  }
  .tree-hs {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 7px 9px;
    border: 1px solid var(--tree-line);
    border-radius: 6px;
    background: var(--tree-card);
    font-size: 11px;
    color: var(--tree-ink-soft);
  }
  .tree-hs-head {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .tree-hs-kicker {
    font-weight: 600;
    color: var(--tree-ink);
  }
  .tree-hs-count {
    font-variant-numeric: tabular-nums;
    color: var(--tree-ink);
  }
  .tree-hs-scope {
    font-size: 10.5px;
    color: var(--tree-ink-dim);
  }
  .tree-hs-group {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tree-hs-glabel {
    font-size: 10.5px;
    color: var(--tree-ink-dim);
  }
  .tree-hs-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    padding: 2px 4px;
    border-radius: 4px;
    background: var(--tree-bg);
  }
  .tree-hs-row.stale {
    box-shadow: inset 2px 0 0 var(--tree-line-strong);
  }
  .tree-hs-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tree-ink);
  }
  .tree-hs-meta {
    flex: none;
    max-width: 130px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tree-ink-dim);
  }
  .tree-hs-time {
    flex: none;
    font-variant-numeric: tabular-nums;
    color: var(--tree-ink-dim);
  }
  .tree-hs-stale {
    flex: none;
    padding: 0 4px;
    border: 1px solid var(--tree-line-strong);
    border-radius: 3px;
    font-weight: 600;
    color: var(--tree-ink);
  }
  .tree-hs-copy {
    flex: none;
    height: 18px;
    padding: 0 6px;
    border: 1px solid var(--tree-line);
    border-radius: 4px;
    background: transparent;
    color: var(--tree-ink-dim);
    font: inherit;
    font-size: 10.5px;
    cursor: pointer;
  }
  .tree-hs-copy:hover {
    background: var(--tree-hover);
    color: var(--tree-ink);
  }
  .tree-hs-more {
    font-size: 10.5px;
    color: var(--tree-ink-dim);
  }
`
