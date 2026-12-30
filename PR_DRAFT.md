# 修复：自动切换/路由后，聊天声明的模型以实际 serving 的模型为准

## 1. 原来是怎么样的

- **线上证据**：同一段 CodeBuddy 对话里，UI「powered by」徽章和系统上下文写的是 `You are powered by the model named Claude-Sonnet-5-1M, the exact model ID is claude-sonnet-5-1m`（Claude Sonnet 5）；但同一会话原始日志显示部分轮次实际由 `requestModelId=hy4.1-flash` / `requestModelName="Hy4.1 flash"`（Hy4.1 flash）生成。产品负责人回读日志才发现不一致。
- **根因定位**：`<codebuddy_background_info>You are powered by the model named {{modelName}}. The exact model ID is {{modelId}}.</codebuddy_background_info>` 不在本仓库（全仓搜索 `powered by the model named`、`codebuddy_background_info`、`requestModelId` 均为 0 命中），而是 CodeBuddy CLI harness 的 `product.json` 模板，派发前用「已选模型」渲染；跨模型派发发生在 agent-desk / WorkBuddy 托管后端（同样不在本仓库），因此**无法在本地完整复现后端路由**。本仓库 `docs/site/content/docs/telemetry.mdx:35-36` 的 usage-limit continuation / automatic account switching 只切换账号（`src/main/providers/accounts/automatic-account-switch.ts` 无任何 model 字段），不会把 `claude-sonnet-5-1m` 换成 `hy4.1-flash`。
- **本仓库内的同类缺陷**：`src/main/native-chat/agent-session-wire/options/structured-agent-session-ran-options.ts:253` 已能拿到派发证据 `executed.model`，但 `src/main/runtime/agent-session/records/agent-session-record-options.ts:125-143`（`recordAgentSessionRanOptions`）遇到 `saved.model !== model` 直接 `return record`，保留旧的已配置模型；随后 `src/main/native-chat/agent-session-wire/operations/structured-agent-session-target-selection.ts:268-317`（`flushPendingModelChange`）清除 `pendingModelChange` 却仍写回旧的 `curOpts`，而 `modelSwitchStatusBody`（`agent-session-record-options.ts:205-210`）按 `pendingModelChange.toModel` 生成切换横幅。于是 UI 的模型徽章（`NativeChatSessionOptionPickers.tsx:190-195`）与切换横幅都停留在配置值，而不是实际 serving 的模型。完整证据与前后对照见 `BUG_EVIDENCE.md`。

## 2. 改完之后是怎么样的

- 仅改 `src/main/runtime/agent-session/records/agent-session-record-options.ts:125-155`：当存在 `pendingModelChange` 且收到 `executed.model` 派发证据与 `saved.model` 不一致时，认定派发证据优先于保存的意图，把 `options.model` 更新为实际 serving 的模型，并在 `pendingModelChange.toModel` 与 serving 模型不同时同步修正 `toModel`、清掉过期的 `toModelLabel`；无 `pendingModelChange` 时仍保留原有并发保护。
- 用真实函数做的前后对照（配置/声明 `claude-sonnet-5-1m`，派发证据 `hy4.1-flash`）：
  - 改前：`options={"model":"claude-sonnet-5-1m"}`；横幅 `Switched model from Claude Sonnet 5 to Claude Sonnet 5`（徽章仍指旧模型）。
  - 改后：`options={"model":"hy4.1-flash"}`；横幅 `Switched model from Claude Sonnet 5 to Hy4.1 Flash`（徽章与横幅都指向实际 serving 的模型）。
- 验证：`codex-structured-turn-effort.test.ts` 26 项、`acp-structured-handshake-session-open.test.ts` + `rpc-change-origin.test.ts` 18 项全部通过；`pnpm tc:node` 无类型错误；`oxlint --threads=2`、`oxfmt --threads=2 --check` 通过。

## 3. 会有什么样的影响

- 影响范围仅限「切换/路由进行中（`pendingModelChange` 存在）+ 派发证据返回不同 model」这一条路径；普通轮次不触发，UI 徽章、会话记录和切换横幅不会再声明一个未实际 serving 的模型。
- 边界情况：`pendingModelChange.toModel` 已等于 serving 模型时保留其 display label；无 `pendingModelChange` 的并发旧轮次仍被原守卫拒绝，不会回滚用户新选的模型；`options` 合并顺序改为 `{ ...saved, ...added }`，`added` 只含缺失键或本次服务的 model，其他已保存选项不变。
- 无回归确认：上述 44 项相关测试、`tc:node`、lint/format 全绿，前后对照显示无切换路径输出等价。
- **范围说明**：线上「powered by」系统提示与徽章由 agent-desk / CodeBuddy 侧渲染，本 PR 不冒充后端修复；后端需把回执中的实际 `requestModelId` 逐轮回写到上下文与徽章（见下节方案 C）。

## 4. 有几种改法

- **A（采用）**：在 `recordAgentSessionRanOptions` 用派发证据 `executed.model` 覆盖保存的模型并同步 `pendingModelChange`。改动 1 个文件、约 14 行，直接让客户端的模型记录和切换横幅与实际 serving 模型一致，同时保留无切换路径的并发保护。
- **B**：在 `flushPendingModelChange` 仅按 `pendingModelChange.toModel` 写横幅、跳过或改写 `options`。改动也不大，但 `record.options.model` 仍可能停留旧值，UI 徽章继续失准，治标不治本。
- **C（后端根治，需在 agent-desk / CodeBuddy 实施）**：由托管后端在响应回执中带出实际 serving 的 `requestModelId`，逐轮重渲染 `<codebuddy_background_info>` 与 UI 徽章，并禁止用派发前选定的 `{{modelName}}`/`{{modelId}}` 冒充实际模型。这是线上问题的完整修复，但代码不在本仓库，无法在此 PR 内实现。
