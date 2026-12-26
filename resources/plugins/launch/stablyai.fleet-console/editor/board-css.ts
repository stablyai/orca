/**
 * F-726 §2.2：面板整张样式表，从 editor/board.tsx 逐字节搬来——只加了 `export`，
 * 一条规则、一处缩进、一个顺序都没动。
 *
 * 唯一消费点是 board.tsx 的 `styleEl.textContent = BOARD_CSS`。`.fleet-board` 消费的那组
 * `--fleet-*` 根节点变量由 board.tsx 的 applyTypography 写入，判据留在原地的 F-508 注释里
 * （mountBoard 内部本单不许动，所以那条注释原样留着，这里只指过去）。
 * 树形画布另有自己那张样式表（board-tree-dom-styles.ts 的 TREE_STYLES_BASE），两套互不覆盖。
 */
export const BOARD_CSS = `
html,body,#root{height:100%;margin:0}
body{background:var(--orca-background,#0a0a0a)}
#root{display:flex}
.fleet-board{position:relative;flex:1;min-width:0;height:100%;min-height:0;display:flex;flex-direction:column;background:var(--orca-background,#0a0a0a);color:var(--orca-foreground,#f0f0f0);font-family:var(--fleet-font-family,var(--orca-font-sans,-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif));font-size:var(--fleet-font-size,13px);line-height:var(--fleet-line-height,1.45);font-weight:var(--fleet-font-weight,400);font-variant-ligatures:var(--fleet-ligatures,normal);font-feature-settings:var(--fleet-ligature-features,normal);-webkit-font-smoothing:antialiased;
--lane-surface:color-mix(in srgb,var(--orca-muted,#262626) 55%,var(--orca-background,#0a0a0a));
--ink-body:color-mix(in srgb,var(--orca-foreground,#f0f0f0) 88%,transparent);
--ink-note:color-mix(in srgb,var(--orca-foreground,#f0f0f0) 64%,transparent);
--ink-attention:color-mix(in srgb,#f97316 50%,var(--orca-foreground,#f0f0f0));
--ink-working:color-mix(in srgb,#facc15 50%,var(--orca-foreground,#f0f0f0));
--ink-review:color-mix(in srgb,#10b981 50%,var(--orca-foreground,#f0f0f0));
--ink-done:color-mix(in srgb,#16a34a 50%,var(--orca-foreground,#f0f0f0));
--ink-failed:color-mix(in srgb,#e40014 50%,var(--orca-foreground,#f0f0f0));
--tint-attention:color-mix(in srgb,#f97316 12%,transparent);
--tint-working:color-mix(in srgb,#facc15 10%,transparent);
--tint-review:color-mix(in srgb,#10b981 10%,transparent);
--tint-done:color-mix(in srgb,#16a34a 7%,transparent);
--tint-failed:color-mix(in srgb,#e40014 10%,transparent);
--edge-attention:color-mix(in srgb,#f97316 45%,transparent);
--edge-working:color-mix(in srgb,#facc15 45%,transparent);
--edge-review:color-mix(in srgb,#10b981 45%,transparent);
--edge-done:color-mix(in srgb,#16a34a 32%,transparent);
--edge-failed:color-mix(in srgb,#e40014 42%,transparent);
--ink-fail-human:color-mix(in srgb,#f59e0b 55%,var(--orca-foreground,#f0f0f0));
--tint-fail-human:color-mix(in srgb,#f59e0b 10%,transparent);
--edge-fail-human:color-mix(in srgb,#f59e0b 42%,transparent);
--focus-ring:color-mix(in srgb,var(--orca-foreground,#f0f0f0) 55%,transparent)}
.fleet-board,.fleet-board *{box-sizing:border-box}
.fleet-board button{font-family:inherit}
.fleet-board :is(button,input,textarea,select):focus-visible{outline:2px solid var(--focus-ring);outline-offset:1px}
.tabular{font-variant-numeric:tabular-nums}
.mono{font-family:var(--orca-font-mono,'SF Mono',ui-monospace,Menlo,Consolas,monospace)}
.toolbar{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:8px;row-gap:6px;padding:8px 12px;border-bottom:1px solid var(--orca-border,rgb(255 255 255 / 0.07))}
.meter{display:inline-flex;align-items:center;gap:7px;font-size:11.5px;color:var(--orca-muted-foreground,#acacac);white-space:nowrap}
.meter b{color:var(--orca-foreground,#f0f0f0);font-weight:600}
.meter-bar{width:96px;height:5px;border-radius:999px;background:var(--orca-muted,#262626);overflow:hidden}
.meter-bar i{display:block;height:100%;background:#facc15;border-radius:999px}
.chip{height:24px;padding:0 9px;border-radius:999px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--orca-muted-foreground,#acacac);background:transparent;cursor:pointer}
.chip.on{background:var(--orca-muted,#262626);color:var(--orca-foreground,#f0f0f0);border-color:transparent}
.chip .count{color:var(--orca-muted-foreground,#acacac)}
.search{height:24px;flex:0 1 168px;min-width:96px;width:auto;border-radius:6px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:transparent;color:var(--orca-foreground,#f0f0f0);font-size:11.5px;padding:0 8px;font-family:inherit}
.search::placeholder{color:var(--orca-muted-foreground,#acacac)}
.search.inject{flex:1 1 auto;min-width:110px;width:auto}
.toolbar>.btn.primary{margin-left:auto}
.btn{height:24px;padding:0 10px;border-radius:6px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:transparent;color:var(--orca-foreground,#f0f0f0);font-size:11.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer}
.btn.primary{background:var(--orca-primary,#e5e5e5);color:var(--orca-primary-foreground,#171717);border-color:transparent;font-weight:500}
.btn.ghost{color:var(--orca-muted-foreground,#acacac)}
.btn.success{border-color:var(--edge-review);background:var(--tint-review);color:var(--ink-review)}
.btn.danger{border-color:var(--edge-failed);background:var(--tint-failed);color:var(--ink-failed)}
.btn:disabled{opacity:0.45;cursor:default}
.board-wrap{position:relative;flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.board{flex:1;min-width:0;display:flex;gap:8px;padding:12px;overflow-x:auto;overflow-y:hidden}
.lane{min-width:180px;flex:1 1 0;display:flex;flex-direction:column;border-radius:12px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:var(--lane-surface)}
.lane-head{display:flex;align-items:center;gap:8px;padding:8px 12px}
.lane-title{font-size:11px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;color:var(--orca-muted-foreground,#acacac)}
.lane-count{margin-left:auto;border-radius:999px;background:var(--orca-background,#0a0a0a);padding:0 6px;font-size:11px;color:var(--orca-muted-foreground,#acacac)}
.lane-body{flex:1;min-height:0;overflow-y:auto;padding:0 8px 8px;display:flex;flex-direction:column;gap:8px}
.lane-hint{margin:auto;padding:8px;font-size:11px;color:var(--orca-muted-foreground,#acacac);text-align:center}
.lane-sub{padding:0 12px 6px;font-size:11px;line-height:1.35;color:var(--ink-attention)}
.empty-banner{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:var(--lane-surface)}
.empty-label{font-size:12.5px;font-weight:600}
.empty-hint{font-size:11.5px;color:var(--orca-muted-foreground,#acacac)}
.frame-notice{flex:none;padding:8px 12px;font-size:11.5px;border-bottom:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:var(--lane-surface);color:var(--ink-note)}
.frame-notice.is-error{border-bottom-color:var(--edge-failed);background:var(--tint-failed);color:var(--ink-failed)}
.card{position:relative;display:flex;flex-direction:column;gap:6px;border-radius:8px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:var(--orca-card,#171717);padding:10px;text-align:left;cursor:pointer}
.card.selected{border-color:var(--focus-ring);box-shadow:0 0 0 1px var(--focus-ring)}
.card.t-attention{border-color:var(--edge-attention);background:var(--tint-attention)}
.card.t-working{border-color:var(--edge-working);background:var(--tint-working)}
.card.t-review{border-color:var(--edge-review);background:var(--tint-review)}
.card.t-done{border-color:var(--edge-done);background:var(--tint-done)}
.card.t-failed{border-color:var(--edge-failed);background:var(--tint-failed)}
.card.t-fail-human{border-color:var(--edge-fail-human);background:var(--tint-fail-human)}
.unseen-bar{position:absolute;left:0;top:6px;bottom:6px;width:2px;border-radius:2px;background:var(--ink-attention)}
.card-head{display:flex;align-items:center;gap:6px;min-width:0}
/* F-711 核因（本条只登记，不改字体）：真机的等宽不是 .card-title 漏设、也不是宿主帧文档或某个祖先设的，
   而是板子自己的根节点 .fleet-board 把宿主 editor.readTypography 的 cssFontFamily 写进了 --fleet-font-family，
   那个值默认就是编辑器/终端的等宽栈（shared/editor/editor-typography.ts resolveEditorFontStack 的 buildFontFamily('')
   兜底），排在 var() 第一位，盖掉了帧根上的 --orca-font-sans。要修的是那条通道，不在卡片上再盖一层字体。 */
.card-title{flex:1;min-width:0;font-size:12.5px;font-weight:500;color:var(--orca-foreground,#f0f0f0);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card-title.unseen{font-weight:600}
.dot{width:7px;height:7px;border-radius:50%;flex:none}
.d-attention{background:#f97316}
.d-working{background:#facc15}
.d-review{background:#10b981}
.d-done{background:#16a34a}
.d-queued{background:var(--orca-muted-foreground,#acacac)}
.d-failed{background:#e40014}
.d-fail-human{background:#f59e0b}
.card-body{font-size:12px;line-height:1.35;color:var(--ink-note);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ask{display:flex;gap:5px;align-items:flex-start;border-radius:6px;padding:5px 7px;background:var(--tint-attention);color:var(--ink-attention);box-shadow:inset 0 0 0 1px var(--edge-attention);font-size:11px}
.chips-row{display:flex;flex-wrap:wrap;gap:4px}
.mini{display:inline-flex;align-items:center;gap:3px;border-radius:4px;background:color-mix(in srgb,var(--orca-muted-foreground,#acacac) 14%,transparent);padding:1px 5px;font-size:10px;color:var(--orca-muted-foreground,#acacac)}
.mini.mono{font-size:10px}
.pill{display:inline-flex;align-items:center;border-radius:999px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));padding:1px 6px;font-size:10px;line-height:1.4;color:var(--orca-muted-foreground,#acacac)}
.pill.p-attention{border-color:var(--edge-attention);background:var(--tint-attention);color:var(--ink-attention)}
.pill.p-working{border-color:var(--edge-working);background:var(--tint-working);color:var(--ink-working)}
.pill.p-review{border-color:var(--edge-review);background:var(--tint-review);color:var(--ink-review)}
.pill.p-done{border-color:var(--edge-done);background:var(--tint-done);color:var(--ink-done)}
.pill.p-failed{border-color:var(--edge-failed);background:var(--tint-failed);color:var(--ink-failed)}
.pill.p-fail-human{border-color:var(--edge-fail-human);background:var(--tint-fail-human);color:var(--ink-fail-human)}
.mini-failed{color:var(--ink-failed);background:var(--tint-failed)}
.mini-fail-human{color:var(--ink-fail-human);background:var(--tint-fail-human)}
/* F-106 依赖：徽标默认中性，未满足转等待色；抽屉依赖区每行「T-1 完成」+ 未满足标。 */
.mini-dep.dep-blocked{color:var(--ink-attention);background:var(--tint-attention)}
.dep-list{display:flex;flex-direction:column;gap:5px;font-size:11.5px}
.dep-row{display:flex;align-items:center;gap:7px;color:var(--ink-body)}
.dep-row .dep-id{font-family:var(--orca-font-mono,'SF Mono',ui-monospace,Menlo,Consolas,monospace);flex:none}
.dep-row .dep-status{color:var(--orca-muted-foreground,#acacac)}
.dep-row .dep-wait{margin-left:auto;flex:none;color:var(--ink-attention)}
.dep-row .dep-ok{margin-left:auto;flex:none;color:var(--ink-done)}
.card-foot{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--orca-muted-foreground,#acacac)}
.scrim{position:absolute;inset:0;background:rgb(0 0 0 / 0.32);z-index:1}
.detail{position:absolute;right:0;top:0;bottom:0;z-index:2;width:380px;max-width:100%;border-left:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:var(--orca-background,#0a0a0a);box-shadow:-14px 0 36px rgb(0 0 0 / 0.45);display:flex;flex-direction:column;min-height:0}
.detail-head{padding:12px 14px 10px;border-bottom:1px solid var(--orca-border,rgb(255 255 255 / 0.07));display:flex;flex-direction:column;gap:8px}
.detail-head-row{display:flex;align-items:flex-start;gap:8px}
.detail-title{flex:1;min-width:0;font-size:13.5px;font-weight:600}
.detail-meta{display:flex;flex-wrap:wrap;gap:5px}
.detail-body{flex:1;min-height:0;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:12px}
.section-label{font-size:10.5px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;color:var(--orca-muted-foreground,#acacac);margin-bottom:6px}
.stat-row{display:flex;gap:8px}
.stat{flex:1;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));border-radius:8px;padding:7px 9px;background:var(--orca-card,#171717);min-width:0}
.stat b{display:block;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.stat span{font-size:10.5px;color:var(--orca-muted-foreground,#acacac)}
.events{display:flex;flex-direction:column;gap:6px;font-size:11.5px;max-height:224px;overflow-y:auto;min-height:0}
.event{display:flex;gap:7px;align-items:flex-start;color:var(--ink-body)}
.event .msg{color:var(--ink-body)}
.event-time{flex:none;font-size:10.5px;color:var(--orca-muted-foreground,#acacac)}
.diff{border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));border-radius:8px;overflow:hidden;font-family:var(--orca-font-mono,'SF Mono',ui-monospace,Menlo,Consolas,monospace);font-size:10.5px}
.diff-head{display:flex;align-items:center;gap:6px;padding:5px 8px;background:var(--orca-muted,#262626);color:var(--orca-muted-foreground,#acacac)}
.diff-stat{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.diff-nav{margin-left:auto;display:inline-flex;align-items:center;gap:5px;flex:none}
.diff-nav .btn{height:20px;padding:0 7px;font-size:10.5px}
.diff-patch{margin:0;padding:8px 10px;max-height:240px;overflow:auto;white-space:pre;text-align:left;color:var(--ink-body)}
.diff-note{padding:8px 10px;font-family:var(--orca-font-sans,'Segoe UI',system-ui,sans-serif);color:var(--orca-muted-foreground,#acacac)}
.action-error{border:1px solid var(--edge-failed);background:var(--tint-failed);color:var(--ink-failed);border-radius:6px;padding:6px 9px;font-size:11.5px}
.detail-foot{flex:none;padding:10px 14px;border-top:1px solid var(--orca-border,rgb(255 255 255 / 0.07));display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.card-actions{display:flex;gap:5px;flex-wrap:wrap}
.card-actions .btn{height:20px;padding:0 7px;font-size:10.5px}
.card-error{border:1px solid var(--edge-failed);background:var(--tint-failed);color:var(--ink-failed);border-radius:6px;padding:3px 7px;font-size:10.5px}
.modal-layer{position:absolute;inset:0;z-index:3;background:rgb(0 0 0 / 0.4);display:grid;place-items:center;padding:16px}
.modal{width:460px;max-width:100%;max-height:100%;display:flex;flex-direction:column;border-radius:12px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:var(--orca-card,#171717);box-shadow:0 24px 64px rgb(0 0 0 / 0.5);overflow:hidden}
.modal-head{flex:none;padding:12px 16px;font-size:13.5px;font-weight:600;border-bottom:1px solid var(--orca-border,rgb(255 255 255 / 0.07))}
.modal-body{flex:1;min-height:0;overflow-y:auto;padding:12px 16px;display:flex;flex-direction:column;gap:10px}
.field{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--orca-muted-foreground,#acacac)}
.field input,.field textarea,.field select{border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));border-radius:6px;background:transparent;color:var(--orca-foreground,#f0f0f0);font-family:inherit;font-size:12px;padding:6px 8px}
.field textarea{min-height:96px;resize:vertical}
.modal-foot{flex:none;padding:10px 16px;border-top:1px solid var(--orca-border,rgb(255 255 255 / 0.07));display:flex;gap:8px;justify-content:flex-end;align-items:center}
/* F-712 智能派发：轻输入弹层沿用 .modal-layer/.modal/.field/.modal-foot，只补两处——
   弹层顶部那条说明（成功=中性、降级=attention 三件套，与 .token-warning 同口径）与窄一档的宽度。 */
.modal-note{font-size:11px;line-height:1.45;color:var(--orca-muted-foreground,#acacac)}
.modal-note.warn{border:1px solid var(--edge-attention);background:var(--tint-attention);color:var(--ink-attention);border-radius:6px;padding:7px 9px;font-size:11.5px}
.dispatch-modal{width:420px}
.dispatch-modal .field textarea{min-height:72px}
.dispatch-hint{font-size:10.5px;color:var(--orca-muted-foreground,#acacac)}
/* F-723 一句话拆单：建单弹层复用同一套表单，只加一行翻页（第几张 / 挂在谁下面 / 跳过这张）。 */
.split-nav{flex:none;display:flex;align-items:center;gap:8px;padding:8px 16px;border-bottom:1px solid var(--orca-border,rgb(255 255 255 / 0.07));font-size:11px;color:var(--orca-muted-foreground,#acacac)}
.split-nav .btn{height:20px;padding:0 7px;font-size:10.5px}
.split-count{font-variant-numeric:tabular-nums;font-weight:600;color:var(--orca-foreground,#f0f0f0)}
.split-rel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.split-item[aria-pressed="true"]{border-color:var(--edge-attention);color:var(--ink-attention)}
.split-dot{width:7px;height:7px;border-radius:50%;background:var(--orca-border,rgb(255 255 255 / 0.16));flex:none;cursor:pointer;border:0;padding:0}
.split-dot.cur{background:#facc15}
.split-dot.made{background:#16a34a}
.split-dot.skip{background:transparent;box-shadow:inset 0 0 0 1px var(--orca-border,rgb(255 255 255 / 0.24))}
/* E1 凭据注入：工具栏状态 pill + 弹层里的状态行/降级警示。刻意不复用 .chip，免得和 lane 过滤 chips 的选择器缠在一起。 */
.token-chip{height:24px;padding:0 9px;border-radius:999px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--orca-muted-foreground,#acacac);background:transparent;cursor:pointer}
.token-chip b{font-weight:600}
.token-chip.s-configured{border-color:var(--edge-done);background:var(--tint-done);color:var(--ink-done)}
.token-chip.s-unknown{border-color:var(--edge-attention);background:var(--tint-attention);color:var(--ink-attention)}
.token-row{display:flex;align-items:baseline;gap:8px;font-size:11.5px;color:var(--ink-body)}
.token-row .k{flex:none;width:88px;color:var(--orca-muted-foreground,#acacac)}
.token-row .v{min-width:0;overflow-wrap:anywhere}
.token-note{font-size:11px;line-height:1.45;color:var(--orca-muted-foreground,#acacac)}
.token-warning{border:1px solid var(--edge-attention);background:var(--tint-attention);color:var(--ink-attention);border-radius:6px;padding:7px 9px;font-size:11.5px;line-height:1.45}
.token-input{border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));border-radius:6px;background:transparent;color:var(--orca-foreground,#f0f0f0);font-family:var(--orca-font-mono,'SF Mono',ui-monospace,Menlo,Consolas,monospace);font-size:12px;padding:6px 8px}
/* F-702/F-703 项目树视图：视图切换 + 项目筛选 + 树行缩进。沿用 .chip/.mini/.pill/.dot，不引新token。 */
.view-switch{display:inline-flex;gap:4px;padding:2px;border-radius:999px;background:var(--orca-muted,#262626)}
.view-switch .chip{height:20px;background:transparent}
.project-filter{display:inline-flex;flex-wrap:wrap;gap:6px;align-items:center;padding-left:6px;margin-left:2px;border-left:1px solid var(--orca-border,rgb(255 255 255 / 0.07))}
.chip.unknown{border-style:dashed}
.tree{flex:1;min-height:0;overflow:hidden;padding:10px 12px 16px;display:flex;flex-direction:column;gap:6px}
.tree-canvas-wrap{flex:1;min-height:0;position:relative;overflow:hidden;display:flex;flex-direction:column;border-radius:10px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:var(--orca-background,#0a0a0a)}
.tree-canvas-wrap canvas{display:block;width:100%;height:100%;cursor:grab}
.tree-project{display:flex;align-items:center;gap:7px;margin-top:8px;padding:4px 6px;border-radius:8px;background:var(--lane-surface)}
.tree-project:first-child{margin-top:0}
.tree-project-name{font-size:12px;font-weight:600;color:var(--orca-foreground,#f0f0f0)}
.tree-caret{flex:none;width:18px;height:18px;border:0;border-radius:4px;background:transparent;color:var(--orca-muted-foreground,#acacac);font-size:11px;line-height:1;cursor:pointer}
.tree-caret:disabled{cursor:default;opacity:0.5}
.tree-row{display:flex;align-items:center;gap:7px;border:1px solid transparent;border-radius:6px;padding:3px 6px;font-size:12px;cursor:pointer}
.tree-row:hover{background:var(--orca-card,#171717)}
.tree-row.context{opacity:0.55}
.tree-row.selected{border-color:var(--focus-ring);background:var(--orca-card,#171717)}
.tree-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--orca-foreground,#f0f0f0)}
.tree-id{flex:none;font-size:10.5px;color:var(--orca-muted-foreground,#acacac)}
.tree-lineage,.tree-unknown{flex:none;color:var(--ink-attention);background:var(--tint-attention)}
.tree-note{font-size:11px;color:var(--ink-attention);padding:2px 6px}
.tree-foot{margin-top:8px;font-size:11px;color:var(--orca-muted-foreground,#acacac)}
/* F-705/F-706 洞察条：三块聚合读数 + 底座证据。沿用 .pill/.mini/.chip/.btn 与同一批 ink/tint token，不引新色。 */
.insights{flex:none;display:flex;flex-wrap:wrap;align-items:stretch;gap:8px;padding:8px 12px;border-bottom:1px solid var(--orca-border,rgb(255 255 255 / 0.07));background:var(--lane-surface)}
.insight{flex:1 1 230px;min-width:0;display:flex;flex-direction:column;gap:5px;border:1px solid var(--orca-border,rgb(255 255 255 / 0.07));border-radius:8px;background:var(--orca-card,#171717);padding:7px 9px}
.insight-label{font-size:10.5px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;color:var(--orca-muted-foreground,#acacac)}
.insight-head{display:flex;flex-wrap:wrap;align-items:center;gap:5px;font-size:11.5px;color:var(--orca-foreground,#f0f0f0)}
.insight-head b{font-weight:600;font-variant-numeric:tabular-nums}
.insight-rows{display:flex;flex-direction:column;gap:3px;min-width:0}
.insight-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px;min-width:0;font-size:11px;color:var(--orca-muted-foreground,#acacac)}
.insight-row .pill{flex:none}
.insight-row .id{font-family:var(--orca-font-mono,'SF Mono',ui-monospace,Menlo,Consolas,monospace)}
.insight-more{font-size:10.5px;color:var(--orca-muted-foreground,#acacac)}
.insight-note{font-size:10.5px;line-height:1.4;color:var(--orca-muted-foreground,#acacac);overflow-wrap:anywhere}
.insight-example{cursor:pointer;font:inherit}
/* F-708 洞察带折叠：开关只是把 .tree-caret 的既有观感放宽到能放下「洞察」二字，摘要行直接复用
   .insight-head/.insight-label 的字号与配色——本块没有新 token、颜色、阴影或字号。 */
.insight-toggle{flex:none;align-self:center;width:auto;padding:0 4px;display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.insight-summary{flex:1 1 auto;min-width:0}
.insight-summary-cell{display:inline-flex;align-items:baseline;gap:5px;min-width:0}
/* F-711 细滚动条：抄宿主 .scrollbar-sleek 的配方（src/shared/styles/scrollbar-sleek.css），
   颜色取宿主 --orca-muted-foreground。Chromium 里标准属性一旦设上就压掉 ▲▼ 原生箭头。 */
.lane-body,.tree{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--orca-muted-foreground,#acacac) 34%,transparent) transparent}
.lane-body:hover,.tree:hover{scrollbar-color:color-mix(in srgb,var(--orca-muted-foreground,#acacac) 48%,transparent) transparent}
.lane-body::-webkit-scrollbar,.tree::-webkit-scrollbar{width:12px;height:12px}
.lane-body::-webkit-scrollbar-track,.tree::-webkit-scrollbar-track{background:transparent}
.lane-body::-webkit-scrollbar-thumb,.tree::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--orca-muted-foreground,#acacac) 28%,transparent);border:3px solid transparent;background-clip:padding-box;border-radius:999px;min-height:28px}
.lane-body::-webkit-scrollbar-thumb:hover,.tree::-webkit-scrollbar-thumb:hover{background-color:color-mix(in srgb,var(--orca-muted-foreground,#acacac) 48%,transparent)}
/* F-707 轮次展开：run 钮走 .btn，链区只是给既有 .event 行加一道左边界。沿用同一批 ink/muted token，不引新色。 */
.runs{display:flex;flex-direction:column;gap:6px}
.run-list{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
.run-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;min-width:0}
.run-anchor{font-size:10.5px;line-height:1.45;color:var(--orca-muted-foreground,#acacac);overflow-wrap:anywhere}
.run-anchor.anchored{color:var(--orca-foreground,#f0f0f0)}
.run-anchor.unknown,.run-anchor.no-launch,.run-anchor.lost{color:var(--ink-attention)}
.run-anchor-id{cursor:help;border-bottom:1px dotted var(--orca-border,rgb(255 255 255 / 0.07))}
.run-list .btn[aria-expanded="true"]{border-color:var(--focus-ring);color:var(--orca-foreground,#f0f0f0)}
.run-note{font-size:10.5px;line-height:1.45;color:var(--orca-muted-foreground,#acacac);overflow-wrap:anywhere}
.run-note.ungroupable{color:var(--ink-attention)}
.run-chain{display:flex;flex-direction:column;gap:6px;padding-left:8px;border-left:2px solid var(--orca-border,rgb(255 255 255 / 0.07))}
.run-chain-head{font-size:11.5px;font-weight:600;color:var(--orca-foreground,#f0f0f0)}
`
