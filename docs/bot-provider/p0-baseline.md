# P0 基线审计：Orca Bot 独立 Provider

- **基线仓库**：`stablyai/orca`（本地工作分支 `huhuhulululu/bot-provider`）
- **基线 Commit SHA**：`89066b3a6a01b6f07f77336de4ce2f222dd5dc29`（`Clamp long item comments behind Show more (#54731)`）
- **基线核对日期**：2026-12-02
- **唯一需求来源**：`Orca-Bot-独立Provider-技术需求.md`（版本 1.0）
- **说明**：本次基线是从工作区初始旧提交 `639d52952d`（`v1.4.214`，尚无 Bots 模块）经主会话确认后重置至最新 `origin/main`（`89066b3a6a01`）确立。

---

## 1. 仓库工程规范摘要

- **构建与检查**（`AGENTS.md`、`.github/CONTRIBUTING.md`）：
  - 包管理器为 `pnpm@12.18.0`（`packageManager` 字段声明），测试基于 Vitest + Bun/Node 混合项目。
  - 变更门禁为 `pnpm check:changed`（覆盖 format、lint、typecheck、受影响测试及路径 ratchet）；迭代期可定向运行 `pnpm test <file.test.ts> --maxWorkers=2`、`pnpm tc:node|tc:web|tc:cli`、`pnpm exec oxlint <files>`、`pnpm exec oxfmt --write <files>`。
  - 类型定义优先写在 `.ts` 而非 `.d.ts`（`src/preload/` 与 `src/shared/` 由 CI 强制检查）。
  - 模块命名禁止 `helpers`、`utils`、`common`、`misc` 等泛化名称，应按具体领域概念命名。
- **平台与架构第一公民**（`AGENTS.md`）：
  - 跨平台（macOS / Linux / Windows）：运行时做平台判断，特别是环境变量大小写（Windows 不区分大小写）和路径拼接（`node:path`）。
  - 远程主机（SSH / Paired Server / WSL）与 Folder Workspaces（Bot 主目录即为 hidden Bots 项目组下的 folder workspace）。
  - UI 必须遵守 `docs/STYLEGUIDE.md`，复用 `src/renderer/src/components/ui/` 的 shadcn 原语和 `BotSettingsRows` 风格。

---

## 2. 精确文件清单

### 2.1 Bot Schema、持久化与 RPC 契约

| 文件路径                                                          | 职责                                                                                                                                        |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/bots/bot-record-schemas.ts`                           | `BotSchema`、`BOT_AGENTS`（已含 `claude`、`codex`、`pi`、`codebuddy` 等 22 种 agent）、`hostId` 当前为 `z.literal(LOCAL_EXECUTION_HOST_ID)` |
| `src/shared/bots/bot-launch.ts`                                   | `BotLaunchSchema`（仅含 `model` 与 `options`），无认证/Provider 字段                                                                        |
| `src/shared/rpc-contract/bots-lifecycle-params.ts`                | `BotCreate`、`BotUpdate`（`.strict()`）、`BotDelete` 的 Zod 参数契约                                                                        |
| `src/shared/rpc-contract/bots-params.ts`                          | `applyBotUpdates()`、Bot 会话/记忆/花名册等 RPC 参数                                                                                        |
| `src/main/persistence/loading-store/bot-state/bot-persistence.ts` | `BotPersistence`（`getBots`/`saveBot`/`removeBot`，按 `splitBotsByOlderBuildSupport` 分拆旧版兼容字段）                                     |
| `src/main/bots/bot-controller.ts`                                 | `BotController`（串行化 `create`/`update`/`delete`、目录创建与事件通知）                                                                    |
| `src/main/runtime/rpc/methods/bots.ts`                            | `bots.list`、`bots.update`、`bots.delete` 等 RPC 方法实现                                                                                   |
| `src/main/runtime/rpc/methods/bot-rpc-methods.ts`                 | 汇总全部 Bot 相关 RPC 方法注册                                                                                                              |

### 2.2 Bot 启动、会话与定时任务

| 文件路径                                            | 职责                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `src/main/bots/bot-chat-session.ts`                 | `startBotSession()`、`runtimeBotChats()`：为 Bot 主目录创建或打开 native chat session             |
| `src/main/bots/bot-start-options.ts`                | `botStartOptions()`：合并 Bot 自身 `launch` 选项与全局 Agent 默认设置（后台任务跳过上次手动选择） |
| `src/main/bots/bot-automation-sessions.ts`          | `botAutomationSessions()`、`runtimeBotAutomationSessions()`：定时任务/事件触发的 Bot 会话入口     |
| `src/main/bots/bot-background-run.ts`               | Look around / Tidy-up 后台运行电源门控与超时控制                                                  |
| `src/main/bots/bot-structured-session-wiring.ts`    | `botStructuredSessionWiring()`：将 Bot 主目录记录映射到会话指令、MCP 工具、技能链接、启动前检查   |
| `src/main/runtime/orca-runtime-bot-session-host.ts` | Runtime 侧挂载 `botStructuredSessionWiring`                                                       |

### 2.3 Native Chat / Claude 启动链与认证隔离现状

| 文件路径                                                                                   | 职责                                                                                                                                                   |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/main/runtime/agent-session/launch/structured-agent-launch-composition.ts`             | `composeStructuredLaunch()`、`structuredAgentLaunchSources()`：统一组装 cwd、baseEnv、agentEnv、sealing 与 `inheritedEnvToDelete`                      |
| `src/main/runtime/agent-session/installation/structured-agent-runtime-registrations.ts`    | 注册 Claude / Codex / ACP / Pi 适配器（`createClaudeAdapter`、`createCodexAdapter`、`createAcpAdapter`、`PI_RPC_RUNTIME_REGISTRATION`）                |
| `src/main/runtime/agent-session/installation/structured-agent-session-runtime-contract.ts` | `StructuredAgentSessionRuntimeDeps` 依赖契约                                                                                                           |
| `src/main/claude/structured/launch/claude-structured-launch-resolution.ts`                 | `claudeStructuredLaunchPart()`：解析 Claude CLI、env、account home、SDK options（使用 `@anthropic-ai/claude-agent-sdk`）                               |
| `src/main/claude/structured/launch/claude-structured-child-env.ts`                         | `claudeChildEnvAsync()`、`claudeProbeEnvAsync()`：合并继承 env 与用户 overlay                                                                          |
| `src/main/claude/structured/launch/claude-launch-account.ts`                               | `prepareClaudeLaunchAccount()`：调用 `ClaudeProfileRouter.prepareLaunch()` 并将 `CLAUDE_CONFIG_DIR` 写入子进程 env                                     |
| `src/main/claude-accounts/profiles/routing/claude-profile-router.ts`                       | `ClaudeProfileRouter`：管理宿主多 Claude 订阅账号目录及 `selected-host` 指针文件                                                                       |
| `src/main/claude-accounts/runtime-auth/environment.ts`                                     | `CLAUDE_AUTH_ENV_VARS`（`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`CLAUDE_CODE_OAUTH_TOKEN`、`AWS_BEARER_TOKEN_BEDROCK`）与 `applyClaudeEnvPatch()` |
| `src/main/claude/structured/journal/claude-assistant-failures.ts`                          | Claude 401/403/model_not_found 错误分类与重试收敛                                                                                                      |

### 2.4 安全凭证存储机制（已有可复用设施）

| 文件路径                                               | 职责                                                                                                                                                                 |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/secure-storage/secret-store.ts`            | 进程无关的 `SecretStore` 抽象（`isEncryptionAvailable`、`encryptString`、`decryptString`、`describeSealing`）                                                        |
| `src/main/host/electron-secret-store.ts`               | Electron `safeStorage` 适配实现（OS 钥匙串封装）                                                                                                                     |
| `src/main/orcad/credentials/orcad-secret-store.ts`     | 无头 `orcad` 服务端的密钥封装实现                                                                                                                                    |
| `src/main/bots/bot-tool-credential-envelope.ts`        | Bot 工具凭证的密封信封格式（`sealed:`/`plain:` + 绑定校验 + `refuseUnsealedSecrets` 拒绝无钥匙串明文落盘）                                                           |
| `src/main/bots/bot-tool-credentials.ts`                | 基于 `writeSecureFile` 与串行队列的 Bot 工具密钥存储                                                                                                                 |
| `src/main/credentials/encrypted-api-key-file-store.ts` | 通用加密 API Key 文件存储（注意：其默认在无钥匙串时降级明文，**不可**直接用于 Bot 独立 Provider，必须采用类似 `bot-tool-credential-envelope.ts` 的硬拒绝无加密策略） |

### 2.5 Worker 派发、导出与分享、设置界面

| 文件路径                                                                                            | 职责                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main/bots/bot-work-start.ts`                                                                   | `prepareBotWorkerStart()`：记录 Bot 发起的 Worker 任务与 Dispatch 归属                                                                                                            |
| `src/main/runtime/rpc/methods/orchestration/worker/start/local-worker-start.ts`                     | `startLocalWorker()`：本地 Worker 启动主入口                                                                                                                                      |
| `src/main/runtime/rpc/methods/orchestration/worker/start/worker-chat-lineage.ts`                    | `startsInChatLineage()`：判断 Worker 是否源自 Bot Home 及其下游 Follow-up / Retry 谱系                                                                                            |
| `src/main/runtime/rpc/methods/orchestration/worker/start/placement/worker-start-agent-placement.ts` | `placeWorkerAgent()`：为 Worker 创建工作树与 structured chat / terminal                                                                                                           |
| `src/main/bots/sharing/bot-package-export.ts`                                                       | `botPackageFor()`、`BotShareCandidates`：Bot 分享导出（`bot.json` 仅保留 `name`/`avatar`/`purpose`/`agentHint`/`skills`/`tools`/`connectors`/`schedules`/`memory`，天然不含密钥） |
| `src/main/bots/bot-package-apply.ts`                                                                | `applyBotPackage()`：导入分享包/模板包并写入 `BOT_SHARED_SETUP_FILE`                                                                                                              |
| `src/renderer/src/components/bots/settings-view/BotSettingsRoot.tsx`                                | Bot 设置首页（Agent / Permissions / Computer / Schedule / Access / Sharing / Notifications）                                                                                      |
| `src/renderer/src/components/bots/settings-view/BotSettingsSubpage.tsx`                             | Bot 设置二级子页面路由                                                                                                                                                            |
| `src/renderer/src/components/settings/bots/BotGeneralSettings.tsx`                                  | `BotAgentSettings`（Agent 与模型选择）与 `BotPermissionSettings`                                                                                                                  |

---

## 3. 现有调用链图

```mermaid
flowchart TD
  UI["BotSettingsRoot / BotAgentSettings"] -->|"RPC bots.update"| BotRPC["src/main/runtime/rpc/methods/bots.ts"]
  BotRPC --> BotCtrl["BotController.update()"]
  BotCtrl --> BotPersist["BotPersistence.saveBot()"]

  ChatEntry["Home Chat / 外部消息 / bots.session.start"] --> StartBot["startBotSession()"]
  AutoEntry["定时任务 / Look around / Tidy-up"] --> AutoSess["botAutomationSessions()"] --> StartBot
  StartBot --> CreateSess["createStructuredAgentSessionForWorktree / Background"]

  WorkerEntry["Bot 调用 worker-start / retry / follow-up"] --> LocalWorker["startLocalWorker()"]
  LocalWorker --> PlaceWorker["placeWorkerAgent()"] --> CreateSess

  CreateSess --> Host["StructuredAgentSessionHost"]
  Host --> Compose["composeStructuredLaunch()"]
  Compose --> Wiring["botStructuredSessionWiring (botOfRecord)"]
  Compose --> ClaudePart["claudeStructuredLaunchPart()"]
  ClaudePart --> ChildEnv["resolveClaudeChildEnvSources + claudeChildEnvAsync"]
  ClaudePart --> AcctPrep["prepareClaudeLaunchAccount()"]
  AcctPrep --> Router["ClaudeProfileRouter.prepareLaunch()"]
  Router -->|"宿主全局 selected-host + CLAUDE_CONFIG_DIR"| Spawn["Claude Agent SDK / CLI 子进程"]
  ChildEnv -->|"未清理宿主订阅/冲突认证变量"| Spawn
```

---

## 4. 现有缺口清单

1. **无独立 Provider 实体与 Bot 执行绑定模型**：`BotSchema` 仅记录 `agent` 和 `launch`（`model` / `options`），没有任何 `authMode`、`providerId` 或 `modelOverride` 概念；所有 Bot 会话与普通会话一样跟随宿主全局 `ClaudeProfileRouter` 和进程环境。
2. **无按 Bot 隔离的启动认证环境与冲突变量清理**：
   - `claudeStructuredLaunchPart()` 总是调用 `prepareClaudeLaunchAccount(router, ...)` 注入宿主当前选中的 `CLAUDE_CONFIG_DIR`（订阅登录目录），并保留继承环境变量中的 `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `CLAUDE_CODE_OAUTH_TOKEN` / `AWS_BEARER_TOKEN_BEDROCK` / `ANTHROPIC_BASE_URL`。
   - 若直接往 `process.env` 或全局 settings 注入 API Key，会污染所有普通 Claude Code 会话和其他 Bot。
   - 即使注入 `ANTHROPIC_API_KEY`，若仍指向宿主订阅 `CLAUDE_CONFIG_DIR` 或未剥离 `CLAUDE_CODE_OAUTH_TOKEN`/`ANTHROPIC_AUTH_TOKEN` 与宿主登录态，仍可能触发认证冲突或串用宿主订阅。
3. **无 Provider 级安全凭证存储与引用机制**：现有 `bot-tool-credentials` 面向 MCP HTTP 工具 headers/OAuth，尚无供独立 API Provider 使用的 `credentialRef` 密封凭证库（禁止明文回退，严格绑定 Provider ID 与执行设备）。
4. **无配置完整性强校验（Fail-Closed）**：当前缺少“显式 `provider` 模式缺失配置、凭证被删/不可解密、端点非法、或执行设备不匹配时直接拒绝启动，禁止静默回退宿主订阅”的机制。
5. **Worker 继承链路未传递独立 Provider**：`startLocalWorker` 仅在 `worker-chat-lineage.ts` 传递了 `chatLineage` 和 `parentPermission`，未把发起 Bot 的有效执行上下文/Provider 绑定继承到 Worker 及后续重试/恢复/follow-up 链路。
6. **无独立 Provider 设置界面与连接测试**：`BotAgentSettings` 仅支持选择 Agent 和 Model，无“宿主默认认证 / 独立 Provider”切换、Provider 列表管理（名称、协议、Base URL、默认模型、安全密钥输入/替换/清除且不回显）、连接测试（验证协议/端点/密钥但不宣称确认赠金扣款）。
7. **无面向独立 API Provider 的细粒度错误分类与脱敏诊断**：`claude-assistant-failures.ts` 当前仅区分 `notSignedIn`、`modelUnavailable`、`providerResponseFailed`，未完整区分缺失凭证、认证失败（401/403）、额度/消费限制（402/insufficient_credits）、限流（429）、模型不可用、网络与协议错误，且需统一脱敏并保留 `request-id`。
8. **导出/导入后的凭证绑定提示缺失**：Bot 分享导出天然不带密钥，但导入页与设置页在分享/导入后尚未提示“如使用独立 Provider，需在当前执行设备重新绑定凭证”。

---

## 5. 与需求文档第 6 节拟议模型的映射

| 需求文档第 6 节概念                                                                                       | 仓库落地模块与数据结构                                                                                                                                                                 | 说明                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ProviderConfig` (`id`, `displayName`, `adapter`, `protocol`, `baseUrl`, `defaultModel`, `credentialRef`) | `src/shared/bots/bot-provider-types.ts`（Zod Schema + 类型）与 `src/main/bots/bot-provider-store.ts`（持久化于 `~/.orca/bot-providers.json`，仅保存非敏感元数据与 `credentialRef`）    | 支持 `adapter: 'claude'`（首期聚焦 Claude 官方/兼容 API 路径，结构可扩展到其他 adapter）与 `protocol: 'anthropic-messages'`；`baseUrl` 经 HTTPS/本地例外校验；`configVersion` 单调递增                                                           |
| 凭证库（`credentialRef`）                                                                                 | `src/main/bots/bot-provider-credentials.ts`                                                                                                                                            | 复用 `SecretStore`（Electron `safeStorage` / OS 钥匙串）+ `writeSecureFile`，信封绑定 `providerId` + `credentialRef` + `executionHostId`，无钥匙串时硬拒绝写入明文                                                                               |
| `BotExecutionConfig` (`authMode: 'host_default' \| 'provider'`, `providerId?`, `modelOverride?`)          | 扩展 `BotSchema`（`src/shared/bots/bot-record-schemas.ts`）的 `execution?: BotExecutionConfig` 可选字段，及 `BotUpdate` / `applyBotUpdates`                                            | 旧 Bot 无该字段，规范化默认 `{ authMode: 'host_default' }`，行为 100% 不变；`.catch(undefined)` 保证低版本或损坏字段不破坏 Bot 记录                                                                                                              |
| `ExecutionContext` (`botId`, `runId`, `executionHostId`, `resolvedProviderId`, `configVersion`)           | `src/main/bots/bot-provider-resolver.ts` 产出的不可变 `ResolvedBotExecutionContext` 快照（含只读 env patch、需删除的冲突 env 列表、专用隔离 `CLAUDE_CONFIG_DIR` 路径、有效模型与版本） | 每次运行/重试/恢复/定时任务/Worker 启动均解析一份独立不可变快照；`provider` 模式缺任一必填项、密钥缺失或设备不匹配直接抛出带分类码的 `BotProviderResolutionError`                                                                                |
| 启动环境隔离                                                                                              | `src/main/bots/bot-provider-launch-env.ts` + 接入 `claude-structured-launch-resolution.ts` 与 `structured-agent-launch-composition.ts`                                                 | 按 adapter 清理冲突认证变量（含 Windows 大小写无关匹配），仅注入本次 `ANTHROPIC_API_KEY`、`ANTHROPIC_BASE_URL`（如自定义）与独立空配置目录（不复制宿主 `~/.claude` 登录态），不修改 `process.env` 或用户全局文件                                 |
| 错误分类与脱敏                                                                                            | `src/shared/bots/bot-provider-errors.ts` + `src/main/bots/bot-provider-connection-test.ts`                                                                                             | 区分 `missing_credential` / `remote_credential_missing` / `auth_failed` / `quota_exceeded` / `rate_limited` / `model_unavailable` / `network_error` / `protocol_error` / `invalid_base_url` / `redirect_blocked`，统一脱敏密钥并保留 `requestId` |

---

## 6. 与上游已合入 PR `#46889` 和开放 PR `#48466` 的关系

### 6.1 与已合入 PR `#46889`（CodeBuddy Bot 支持）

- PR `#46889`（`feat(native-chat): run CodeBuddy Code in Chat and let bots run on it`，2026-11-22 合入）已经将 `codebuddy` 加入 `BOT_AGENTS` 并打通 ACP native-chat。
- 因此，Issue `#45257` 提出的两项诉求中，第 1 项（CodeBuddy Bot 支持）已在基线 `89066b3a6a01` 中完成；本分支聚焦第 2 项中 Claude 官方/兼容 API 独立 Provider 隔离的核心能力，在 PR 说明中严格标注对 `#45257` 为**部分解决**。

### 6.2 与开放 PR `#48466`（按 Bot/Automation 选 Claude 订阅账号）

- 开放中的 PR `#48466`（`feat(accounts): account field on bots and automations, resolve hook`）解决的是**同一宿主多个已保存 Claude 订阅账号之间的选择与路由**（通过 `Bot.account`、`Bot.accountFallback`、`ClaudeProfileRouter.prepareLaunch(requestedAccount)` 以及 `agent.account.resolve` 插件 hook）。
- **本需求与 `#48466` 的职责边界清晰正交**：
  - 当 Bot 处于 `execution.authMode === 'host_default'`（默认模式，包含旧 Bot 缺失 `execution` 字段）时，本实现**完全不干预** `prepareClaudeLaunchAccount` / `ClaudeProfileRouter` 路由链——`#48466` 若后续合入，其 `account` 字段、plugin hook 和账号路由照常接管 `host_default` 模式。
  - 当 Bot 显式处于 `execution.authMode === 'provider'` 时，Bot 走独立 API Provider 路径：跳过 `ClaudeProfileRouter` 宿主订阅目录路由，剥离所有宿主 OAuth/订阅环境变量，改用独立 Provider 的密封 API Key、Base URL 与隔离配置目录，且**绝不回退**到宿主账号或 `#48466` 的账号选择。
- **共存设计原则**：
  - Schema 使用独立嵌套字段 `execution: BotExecutionConfig`（而非占用顶层 `account` 或 `accountFallback`），零字段名冲突。
  - 不重复实现多订阅账号切换或 `agent.account.resolve` hook。
  - 在 `claudeStructuredLaunchPart` 中通过可选依赖 `resolveBotProviderLaunch` 注入独立 Provider 解析结果；返回 `null`（即普通会话或 `host_default` Bot）时原样执行既有 `prepareClaudeLaunchAccount` 逻辑。

---

## 7. `hostId` 与远程执行（A08）的当前边界

- 在基线 `89066b3a6a01` 中，`BotSchema.hostId` 定义为 `z.literal(LOCAL_EXECUTION_HOST_ID)`（源码注释：`v1 bots live on this computer; SSH and WSL hosts come later`）。
- 尽管如此，Schema 与 Resolver 必须预先面向多执行设备设计：
  - `ProviderConfig` / 凭证信封及 `ExecutionContext` 均显式携带 `executionHostId`（默认 `'local'`，允许任意非空设备 ID 用于远程执行解析与测试）。
  - 当解析请求指向非本地 `executionHostId`、或目标执行设备上不存在对应 `credentialRef` 映射、或目标设备离线/凭证已被撤销时，Resolver 必须明确返回 `remote_credential_missing` / `host_offline` / `missing_credential` 错误并提示在执行设备绑定凭证，**严禁静默回退**本地凭证或宿主订阅，**不实现跨设备明文传密**。
