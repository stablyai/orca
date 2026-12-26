/**
 * frame ↔ worker 桥协议。
 * - frame → worker: plugin.request(REQUESTS.x, input)，单条 ≤64KiB 入 / 1MiB 出 / 120s 超时
 * - worker → frame: panels.post(EVENTS.state, snapshot)，单条 ≤256KiB，限速 200 条/10s
 * 命名与 payload 形状是契约：改了要同步 editor/worker/测试三处。
 *
 * ## 面的数量与命名（要自述面清单前先核这里，别凭印象）
 * - 请求面共 **16 个**（= 下面 `REQUESTS` 的键数，注册表由 worker/observer/main-wiring.test.mjs 钉死）：
 *   snapshot / action / createTask / diff / why / command / reportMetric / secretsProbe /
 *   setGithubToken / githubTokenStatus / clearGithubToken / prMap / setPrMap / prMapDelete / recycle /
 *   **draftTask**。
 *   事件面 **1 个**：`EVENTS.state`。
 * - **口径变更记账（T-163 / F-712，这一条就是「新增请求面必须显式记账」的落点）**：
 *   波 26 之前一直是「15 请求 + 1 事件」（第 15 个是 T-141 的 `recycle`）。T-163 为「一句话派发」
 *   加了第 16 个 `fleet.draftTask`，从此本文件与任何写着「15 请求」的旧文档/旧红线都不再对得上——
 *   读到那种说法时按「截至其所属波次」理解。为什么值得破口径：它不是数据读面（不落库、不查库、
 *   不进 snapshot），产物只是**建单表单的草案**，真发仍走 `fleet.createTask` 的校验与
 *   `pending_approval` 门控；代价由硬预算封死（maxTurns=5 / 60s 墙钟，见该键的契约）。
 *   同批被改的计数钉点：`editor/board-insight.test.tsx`（面数断言）、
 *   `worker/observer/main-wiring.test.mjs`（注册表）。
 * - **不存在 `fleet.db` 这个面**，也没有等价的「让面板直接查库」请求：要数据只有 snapshot（投影视图）、
 *   why（决策链）、diff（提交与脏读数）三条，都是 worker 侧组装好的形状。
 * - `fleet.openBoard` **不是请求面**，是 manifest 命令 id（`contributes.commands` 那 5 条之一，
 *   单点在 worker/surface/commands.mjs 的 `FLEET_COMMANDS`：openBoard / newTask / cleanup /
 *   showRunning / showAttention）。面板要跑命令走 `fleet.command`。
 */

export const REQUESTS = {
  /** input: {} → output: FleetSnapshot */
  snapshot: 'fleet.snapshot',
  /**
   * 人工动作。input: { action, taskId, payload? } → output: { ok: true, salvage? }
   * action: 'approve' | 'reject' | 'inject' | 'answer' | 'pause' | 'resume' | 'cancel' | 'focus' | 'markSeen' | 'salvage'
   * D49：入参键名是**闭集**——顶层只有 action/taskId/payload，payload 只有下表列出的键。
   *   未知键（含把理由写在顶层 reason 上这种常见拼错）**拒绝执行**并抛错，错误文案点名该动作
   *   实际接受的键名；不做静默别名，因为静默忽略正是「ok:true 而 detail:{note:null}，评审人写的
   *   理由凭空消失」（真机 EV 5229）的成因。对照：合法但空的理由（省略 note 或 note:''）照旧放行，
   *   落 detail:{note:null}——「没给理由」与「给了但键错」在持久面上因此是两种可辨形态。
   *   错误消息只报键名与值类型，绝不回显任何值（未知键里可能装的是凭据）。
   * payload: approve/reject 时 { note?: string }；inject/answer 时 { text: string }；其余无。
   *   focus 是视图动作（terminal.focus 聚焦任务终端，不改状态），仅 pending_approval 前报错。
   *   cancel 是人工终止通道：仅 pending_approval/queued/running/paused/wait_review 可取消，
   *   终态复用 failed（reason 'cancelled_by_user'），done/failed 拒绝（failed 走带答复重跑）。
   *   salvage（D46 抢救未提交改动）**没有 payload，也没有路径入参**：工作树只取库里的
   *   tasks.worktree_path，分支只取该工作树当前检出的那条（fleet-agent/agent-<taskId>）。
   *   仅 failed/wait_review 开放（running/paused 的 agent 还在写同一棵树，抢它是竞态；done 已由人工
   *   按当时内容放行，不再追加提交），
   *   只做 git add -A + git commit（不 push / 不 merge / 不删工作树 / 不动 git config），受
   *   allowLocalDirectGit 闸门管；树是干净的则不产生提交（幂等），任何失败都不改任务状态。
   *   成功返回额外带 salvage: { committed, commit?, dirtyFiles, dirtyTruncated?, files?, branch? }
   *   （committed:false 时带 reason:'nothing_to_salvage'），并落一条 kind='salvage' 的时间线事件 + 一条审计。
   *   D48：dirtyFiles 按 `git status --porcelain --untracked-files=all` 逐文件计（未跟踪目录不再
   *   折成 1 行），超过 DIRTY_FILE_COUNT_MAX 时计数截断并带 dirtyTruncated:true（此时 dirtyFiles
   *   是下限，正文写「至少 N」）；files 清单另有 SALVAGE_FILE_LIST_MAX 上限，两把尺互不影响。
   */
  action: 'fleet.action',
  /**
   * 新建任务。input: { title, prompt, projectId?, agentKind?, base?, timeoutSec?, maxTurns?, budgetUsd?,
   *   idempotencyKey?, briefPath?, dependsOn?, parentTaskId? } → output: { taskId, deduped? }
   * - F-736：上面那 12 个键是**闭集**，单一事实是 worker/host/task-actions.mjs 的
   *   `CREATE_TASK_PARAM_KEYS`。清单之外的键当场抛 `fleet.createTask: 未知入参 "…"——…只接受 …，
   *   未创建任务`，且抛在任何落库、审计与幂等键派生之前（真机踩法：`{maxTurn: 400}` 少一个 s，
   *   旧代码连看都不看，就按默认回合数把任务建出去并派发了）。**键值**口径不变：省略与 `null`
   *   都算「这一项没给」，闭集只校键名。
   * - briefPath（F-101）：brief 文件路径（workspace 根相对或绝对，≤64KiB）。D52：这是**叠加**语义——
   *   prompt 仍必填非空，worker 把 brief 正文追加在 prompt 之后（prompt 原文 + 路径行 + `---` + brief 全文），
   *   不是替代关系；只给 briefPath 不给 prompt 会被 createTask 拒绝（真机定量见审计 §44.5）。
   * - idempotencyKey（F-103）：不给时 worker 按任务身份派生（标题带 issue 引用优先）；命中已有键返回
   *   已有 taskId 且带 deduped: true（审计另记一条 task.dedupe_hit，键来源一并入 task.created）。
   */
  createTask: 'fleet.createTask',
  /**
   * diff 分页查看（F-401/F-402）。input: { taskId, page? }（page 从 1 起；缺省 1，越界由 worker
   * 夹回有效范围）→ output: { pages, page, lines, patch?, dirtyFiles?, uncommitted?,
   * dirtyTruncated?, error? }：
   * - 成功：patch = 该页 diff 文本（每页 ≤64KiB，整条响应 ≤256KiB —— PRD 非功能项），pages = 总页数、
   *   lines = diff 总行数；空 diff → pages=1、lines=0、patch=''。
   * - 成功时另带 D39 的三个**脏改动读数**键（实现见 worker/host/git-diff.mjs）：patch 比的是
   *   `base...HEAD` 两个提交，工作树与索引一律不看，所以「agent 改了一半就死」的 failed 任务会在
   *   patch 上读成「什么都没干」。worker 于是用同一 cwd 再跑一次
   *   `git status --porcelain --untracked-files=all`，只**数条目**不读内容：
   *   `dirtyFiles` = 脏条目数（0 = 干净）、`uncommitted` = `dirtyFiles > 0` 的便捷布尔、
   *   `dirtyTruncated: true` 只在数到 `DIRTY_FILE_COUNT_MAX` 护栏时出现（此时 dirtyFiles 是**下界**，
   *   正文与看板都按「至少 N」读）。三个键**整体缺席** = 没读到（工作树已不存在 / git 非零退出 /
   *   超时）：「不知道」与「确实干净」在返回体里是两种形状，不能混成一个 0。
   * - 失败（任务缺 worktreePath/base、base 非法、diff 超分页上限、git 非零退出/超时）：
   *   带 error 字段（人读文案），不带 patch。未知 taskId / 缺 taskId 由 handler 直接抛错
   *   （frame 侧 catch 后行内提示）。
   */
  diff: 'fleet.diff',
  /**
   * why 溯源（F-602：任务为何处于当前状态）。input: { taskId, runId? }
   * → output: { taskId, chain: WhyChainEntry[] }（chain 新→旧，≤100 条）。
   * chain 合并任务时间线（events）+ store 的审计读通道 listAudits({ taskId })（audit 表与
   * events 分开写，所以 launch / resume / timeout_* / circuit_open 这些自动决策只在 audit 层）。
   * 替身未实现 listAudits 时链只含任务时间线。
   * runId（F-601 事件可按 run 查询）：时间线只取 events.run_id 等于它的事件（一轮派发一条链）；
   * audit 行没有 run 归属，仍按任务全量并入。缺省/空串 = 任务全时间线。
   */
  why: 'fleet.why',
  /**
   * 波次 3 追加（F-504/F-506）：面板/编辑器请求 worker 跑一条**已声明**的 fleet 命令
   * （`contributes.commands` 里那批，handler 见 worker/surface/commands.mjs）。
   * 为什么开这条：`editor.open`、`commands.run`、`statusBar.update` 都是 worker-only host call
   * （orca-host.d.ts 的 surfaces 标注），面板 frame 里调不到，只能让 worker 代跑，
   * 保证「命令面板里的那条命令」和「迷你面板上的那颗按钮」走的是同一个 handler。
   * input: { command: 'fleet.openBoard' | ..., args?: object }
   * → output: { ok: true, command: string, message?: string }（message = 命令的人话结果）；
   *   未知命令 / 未注册 handler 直接抛错（frame 侧 catch 后行内提示）。
   * - args 是**闭集**（D61 校已知键类型 + 拒未知键）：`fleet.newTask` 自 F-736 起也在这道闸里，
   *   它的键表直接导出自 `fleet.createTask` 的 `CREATE_TASK_PARAM_KEYS`（两处共用一份事实，不手抄
   *   第二张清单），清单外的键在转交 createTask **之前**就拒，`invalid_params` 且不落任何任务。
   */
  command: 'fleet.command',
  /**
   * 板首屏计时上报（D13）：frame 的 console.info / window 全局不进插件日志，生产没有可复核来源，
   * 这里把实测毫秒经受支持请求通道落到 worker 审计。
   * input: { name: <下面 4 个之一>, ms: number } → output: { ok: true }
   * 允许上报的 name 有 **4** 个（白名单单点 = worker/main.mjs 的 `BOARD_METRIC_NAMES`，与
   * editor/board.tsx 的 `BoardMetricName` 逐字一致；拒绝文案 `name 只能是 …` 列的就是这 4 个）：
   * - `first-frame-ms`：mount → 空态首帧提交（§4.2 首屏验收线的口径）。
   * - `first-data-frame-ms`：mount → 第一份**含数据**快照 render 完成后的下一帧。
   * - `snapshot-rpc-ms`（D75 归因）：mount 后第一次 fleet.snapshot 发起 → 返回。大 → 主因在桥/RPC。
   * - `data-to-frame-ms`（D75 归因）：含数据快照 render 提交 → 帧回调真的触发。大 → 主因在合成/帧调度。
   *   后两条是为了拆开 first-data-frame-ms 超线的两种根因；它们都不含对端等待以外的时间，
   *   所以 first-data-frame-ms ≥ 二者之和。
   * 非法 name / 非有限或负数 ms 直接抛错（frame fire-and-forget 自吞）；合法输入写一条
   * kind='board.metric' 的审计，detail 至少含 { name, ms }。
   * 渲染上限 10 秒（D42）：超过上限的值按「挂起/节流间隔」而非首屏耗时处理，先记一条
   * kind='board.metric.rejected' 再抛错，所以「被丢弃」这件事在库里可查，不是静默。
   */
  reportMetric: 'fleet.reportMetric',
  /**
   * D43 可行性探针：只读地回报本机宿主加密存储的**能力**，不含任何凭据内容。
   * input: {} → output: { ok, hostApi, secretsApi, hostHasProtection, protection, protectionVia,
   * protectionError }
   * - `protection` = 'os-keyring' | 'unavailable' | null（null = 这条宿主没有该读数）。
   *   宿主把它定义成 host call（`orca-host.d.ts` 的 `"secrets.protection"`，since host API 1.1，
   *   capability `secrets:own`），而 worker 的 `orca.secrets` 便捷对象（`SecretsApi`）只有
   *   get/set/delete，所以两条路都探、回报走通的那条（`protectionVia`）。
   * - `hostHasProtection` = `orca.host.has('secrets.protection')` 的**能力声明**读数（宿主有没有
   *   advertise 这条 host call）；宿主连 `has()` 都没有时为 null。它和 `protection` 是两件事：
   *   声明可以「有」而实测失败（`protection:null` + `protectionError` 说后一半），
   *   排查「到底是不支持还是读坏了」要同时看这两条。
   * - `unavailable` 时宿主直接拒绝 `secrets.set`（`plugin-secrets-store.ts:93-104`）——
   *   M3 的 PR 门这时卡在宿主/系统层，与插件面无关。
   */
  secretsProbe: 'fleet.secretsProbe',
  /**
   * D43 一次性写入 GitHub token。
   * input: { token: string } → output: { ok, key, protection, length, verified, readBackLength }
   * 只走 `orca.secrets.set(GITHUB_TOKEN_SECRET_KEY, …)` 进宿主加密存储：不落 SQLite、不落 KV、
   * 不落日志、不进 argv、不进错误消息。返回体与审计只有长度，永不含内容。
   * 形状不合（空/超 `GITHUB_TOKEN_MAX_LENGTH`/含空白/不像 PAT）先拒后写，错误消息不回显任何片段。
   * - `readBackLength`：写完立刻 `secrets.get` 读回那条的**长度**；读失败（或回读不是字符串）→ null。
   * - `verified`：`readBackLength === length` —— 这是「确实落进加密存储」的唯一可复核证据。
   *   `ok:true` 只说明 set 没抛错，`verified:false` 才是「写了但读不回来」，两者要分开看。
   *   同名两键也一并写进 kind='github.token.set' 的审计（实现见 worker/main.mjs 的 set 处理器）。
   */
  setGithubToken: 'fleet.setGithubToken',
  /**
   * D43 只读状态面：让审核人不接触明文就能确认注入成功。
   * input: {} → output: { ok, key, configured, state, length, protection, setAt, setAtSource }
   * - `state` 三态（实现见 worker/main.mjs 的 status 处理器）：`'present'` = 读到非空串；
   *   `'absent'` = 宿主回 null/undefined 或空串；`'unreadable'` = `secrets.get` 抛错
   *   （保险库不可用 / 读坏了）——**不等于未配置**，别把它当「没配 token」。
   * - `configured` 是布尔便捷位 = `state === 'present'`（宿主读失败时它也是 false，
   *   想知道「是读不到还是真没配」要看 `state`；早期这里写的 true/false/null 三态已不是实现形状）。
   * - `length` 是长度不是内容；
   * - `setAt` 是插件自己记的写入时刻（宿主没有该读数），来自 `orca.storage`，不含 token。
   */
  githubTokenStatus: 'fleet.githubTokenStatus',
  /**
   * D51 清除面：把宿主加密存储里的 `github_token` 删掉，并一并清掉插件记在 `orca.storage` 的
   * `setAt`（否则状态面会读出自相矛盾的「未配置 + 旧的写入时间」）。
   * input: {} → output: { ok, key, cleared, protection }
   * `cleared` = 宿主确实删掉了一个键；键本来不存在时为 false（**幂等**：重复清除不报错，只回
   * `cleared:false`）。审计只记 `{ key, cleared, protection, hadSetAt }`——除长度类字段外
   * 不含任何内容信息。有了这个面，「写假值 → 读回等长 → 清除」的三段闭环才敢在真机上做。
   */
  clearGithubToken: 'fleet.clearGithubToken',
  /**
   * D45 fork+PR 映射的只读查看面（**不是**凭据面：upstream/fork/base 可以入库入日志）。
   * input: {} → output: { ok, entries, runtimeCount, defaultCount, kvKey, kvUsable, kvReadError, maxEntries }
   * `entries[]` 每条 `{ projectId, upstream, fork, base, source, overridden }`，
   * `source: 'runtime'|'default'` 说清这条从哪来（运行期覆盖顶掉同键的源码默认）。
   */
  prMap: 'fleet.prMap',
  /**
   * D45 映射写入口。input: { projectId, upstream, fork, base } → output: { ok, entry, entryCount, source }
   * 纯配置面：**不**触发 push/PR（PR 仍只在 approve 的伴生动作里发生）。
   * 四个字段各自过闭集形状校验（owner/repo、无空白与控制/Shell 元字符、无 `..`、长度封顶）——
   * 这些值会变成 `git push` 的位置参数与 GitHub API 的 URL 段，是注入面。
   * 校验失败抛错并记 `pr.map.rejected`，detail 只有**字段名 + 枚举 reason + 长度 + 面名 face**，
   * 绝不回显输入原文（note 点名的未知键只进消息，不落审计表）。
   */
  setPrMap: 'fleet.setPrMap',
  /**
   * D59 注销面。T-116 实现侧当时自带面名字面量，因为那一轮 shared/ 冻结在 D58/D60/D61 手上
   * （并发派活的文件归属约束）；合并后由契约侧收下这个键，面名从此只有一处定义。
   * 实现侧符号 worker/host/pr-map.mjs#PR_MAP_DELETE_REQUEST 现在取的是本常量。
   * input: { projectId } -> output: { ok, projectId, tombstoned, changed, entryCount, tombstoneCount }
   * - tombstoned:true = 该键命中源码默认项，KV 里留 { source: 'tombstone' } 遮蔽标记（它不占 64 名额，
   *   取舍理由见 pr-map.mjs 的 remove 上方注释）；纯运行期条目没有第二层要遮蔽，直接物理删并还回名额。
   * - changed:false = 该键本来就不存在或早已注销，幂等成功，不报错。
   * 注销之后：fleet.prMap 视图不再透出该键（连 upstream/fork/base 都不给，只在 tombstoneCount 里计数），
   * resolve() 返回无映射，于是 approve 落回既有 pr.skipped（不 push、不开 PR）。
   * 审计 pr.map.delete 只记键名与结构计数；校验失败记 pr.map.rejected（字段名 + reason + 长度 + face）。
   */
  prMapDelete: 'fleet.prMapDelete',
  /**
   * D50 工作树 / 分支回收面（实现 worker/surface/recycle.mjs）。**这是本插件唯一的破坏性请求面**，
   * 授权范围由用户拍板：只回收「已完全并入主线 且 工作树干净」的那些，脏的跳过并上报，未并入的不动。
   * input: { apply?: boolean, taskId?: string, limit?: number, repo?: string, allRepos?: boolean }
   * F-734：这五个键是**闭集**（单一事实 = `recycle-contract.mjs` 的 `RECYCLE_PARAM_KEYS`）——清单之外的键当场抛
   * `fleet.recycle: 未知入参 "…"`，干跑与 apply 同口径；拼错的键不再静默退化成「少了那个过滤条件」。
   * - `apply` 缺省 **false = 干跑**：只算账、只出清单，一条 git 写命令都不发（`worktree remove` /
   *   `branch -d` 一次都不出现）。真删必须显式 `apply:true`，没有「默认就删」这条路。
   * - `taskId` 省略 = 全量扫 store 的回收态行（done/failed）；给了就只评这一条（未知 taskId 抛错；
   *   非回收态照样出一条 `status_not_recyclable` 的跳过项，点名问就要答「为什么不动」）。
   * - `limit` = 本轮**最多执行**几条候选（干跑不受限，多余候选照样列在 items 里）。
   * - `repo` = 仓库过滤器，只在**本轮解析出的 `mainPath`** 上做（不接受调用方指定的路径）。归一与
   *   `worktree list` 的比对同一套（去首尾空白 / 反斜杠→正斜杠 / 去尾斜杠 / 仅 Windows 大小写不敏感），
   *   命中任一即算：与 mainPath 全等、mainPath 以 `/`+该值结尾、该值就是 basename。
   *   **匹配不上 = 0 候选**（`repoFilter.reason:'repo_filter_no_match'`），绝不退化成「没匹配上就全来」；
   *   一个值命中多个仓 = 不猜，`{ ok:false, error.code:'recycle.repo_ambiguous' }` 并把候选 mainPath
   *   列回去。非字符串 repo 抛错；空串按「匹配不上」处理（不是「全仓」）。
   * - `allRepos` = 显式跨仓开关。**破坏性护栏（T-143）**：`apply:true` 必须 **`repo` 非空 或
   *   `allRepos:true` 二者取一**，否则在**任何判据扫描、任何一条 git 写命令之前**返回
   *   `{ ok:false, apply:false, mode:'dry-run', error:{ code:'recycle.scope_undetermined', reason, repos } }`。
   *   `repos` 是本轮真正扫到的仓（每仓一次只读 `worktree list` 发现，不从 store 拼路径），reason 点明
   *   「默认跨仓不再是可静默发生的事」——不带过滤器的 apply 会把用户另一个真实项目一起删掉。
   *   空串 / 纯空白 repo 不算显式选仓，同样走这条拒绝；`repo` 与 `allRepos` 同时给 = 以 repo 为准
   *   （收窄是授权的子集）。干跑不受此约束（本来就无副作用）。
   * output（字段名即契约，枚举值见 recycle.mjs 的三个 `RECYCLE_*` 常量）：
   * - `apply` / `mode`（'apply'|'dry-run'）回显生效模式；`repo` / `allRepos` 回显请求的范围；
   *   **`repoFilter`** 回显范围的**解析结果**：未过滤 = null，命中 = `{ matched:[mainPath...], unmatched:null,
   *   reason:null }`，没命中 = `{ matched:[], unmatched:<传入值>, reason:'repo_filter_no_match' }`——
   *   审查日志据此分辨「干跑=全仓视图」与「干跑=单仓视图」（`recycle.plan` 审计里同样带这三个字段）。
   * - `repos[]` 列出本轮真正解析到的仓库
   *   `{ mainPath, mainline }`——主线取自该库 `git worktree list --porcelain` 首条记录，不是猜 `main`。
   *   拓扑**按行解析**（store 可同时挂多个项目），所以一个返回体里可能有多条；过滤命中时 `repos[]`
   *   仍是**全量扫到的**仓（范围外的仓要看得见），被授权的子集在 `repoFilter.matched` 里。
   * - `totals.rows` / `considered` / **`candidates`（三条判据全过且落在授权范围内，= apply 真会动的条数）** /
   *   `skipped` / **`outOfScope`（判据全过但仓没授权）** /
   *   `recycled` / `dirPending` / `branchRefused` / `removeFailed` / `deferred`。
   *   恒等式：`skipped + candidates + outOfScope === considered === items.length`。
   * - `skippedByReason`：reason 枚举 → 条数，核对「91 这个量级差在哪」只看这一层。
   * - `items[]` 每个候选一条处置：`{ taskId, status, branch, worktreePath, mainPath, mainline,
   *   disposition: 'candidate'|'skip', reason, merged, clean, eolOnly, inScope, forced, outcome, directory,
   *   detail }`——`mainPath`/`mainline` 为该行的仓库拓扑（未解析到为 null），`merged`/`clean`
   *   是已核到的判据事实（未核到为 null），`inScope` 说该行是否落在授权范围里，`outcome` ∈ RECYCLE_OUTCOMES（干跑候选 =
   *   'dry_run'，判据全过但范围没授权 = 'out_of_scope'），`directory` ∈ RECYCLE_DIRECTORY_STATES 说清**跨平台清理的真实结果**（干跑候选 =
   *   'unchecked'：没去 stat；未执行的条目 = null）：Windows 上
   *   `git worktree remove` 常「元数据已删但目录删不掉」（被宿主进程占着）。F-739 起这一档不再是直接
   *   终态：目录还在就先**当场试一次 link-safe 收尾**（`worker/host/deps-shell.mjs`，路径只取
   *   `tasks.worktree_path` 原值）——只收「顶层只剩 `node_modules`、其中只有链接与空目录」的那种依赖壳，
   *   链接一律 `unlink` 条目本身，**绝不跟着链接递归删**（实测残留壳 693 条顶层链接里 686 条指向全局
   *   store，穿一次伤的是所有工作树），所以收完壳不会动 store 与主仓 `node_modules` 一根汗毛。
   *   收尾成功 → `outcome:'recycled'` + `directory:'removed'`；被否决或 `EBUSY/EPERM` 没收成 → 照旧
   *   `outcome:'recycled_dir_pending'` + `directory:'pending'`（既不算 error 也不算完全成功，整次
   *   recycle 仍 `ok:true`），并在 `detail` 追加收尾证词 `depsShell=<枚举> links=<n> dirs=<n>`
   *   （`not_a_shell` / `too_many` / `io_failed` / `residual` / `cleared` / `absent`，io_failed 还带 errno）。
   *   干跑**永远不发这一刀**：`apply:false` 时目录一个链接都不会被摘（`directory:'unchecked'`）。
   *   `eolOnly:true` = 该树是「status 报脏而 `git diff HEAD` 为空」的 LF→CRLF 假脏；`forced` 只可能是
   *   null 或 `'eol-only'`，后者代表 `git worktree remove` 首次被 git 自己的脏闸门挡下、重证干净后
   *   带 `--force` 补了一次（真脏的树拿不到这一档）。
   * - 闸门 `allowLocalDirectGit`=false 时返回 `{ ok:false, error }`（拒绝在任何参数校验之前）。
   *   范围拒绝（`recycle.scope_undetermined` / `recycle.repo_ambiguous`）的 `error` 是
   *   `{ code, reason, repos }` 对象，且 `apply` 回 **false**（一条写命令都没发）；
   *   请求里的 apply 记在 `recycle.refused` 审计里。非范围拒绝的 error 仍是
   *   `direct-git-policy` 给的字符串——两种形状按 `typeof error` 分辨。
   * 审计：apply 模式逐条落 `recycle.apply` / `recycle.skipped`，两种模式各落一条 `recycle.plan` 汇总；
   * detail 只有 id / 分支 / 路径 / 枚举，不含 git 命令输出原文。
   * 不动 `git config`、不 push、不 fetch、不 prune、不碰 `~/.qoder`；分支只用 `git branch -d`
   * （`-d` 的「未并入就拒删」是 merge-base 判据之外的第二道闸，`-D` 在本面任何路径上都不出现）。
   */
  recycle: 'fleet.recycle',
  /**
   * F-712 方案 A（T-163）「一句话派发」的理解面，F-723 起同时负责**主动拆单**。
   * input: { naturalLanguage: string }（非空，≤4000 字符，
   * 超限由 worker 截断而不是拒——用户的话不许被吞）
   * → output 两种形状，**失败是返回值不是异常**（面板要能原样降级，见下面 error 枚举）：
   * - 成功 `{ drafts: [ { title, prompt, projectId?, agentKind?, briefPath?, timeoutSec?, maxTurns?,
   *   budgetUsd?, parentIndex?, dependsOn?: number[] } ] }`：这是 **createTask 的参数草案清单**，不是任务。
   *   清单**已按创建顺序排好**（父任务与上游排在子任务/下游之前），`parentIndex` / `dependsOn` 是
   *   **指向本清单下标**的边，不是任务 id——草案阶段还没有 id，边由面板在逐张 createTask 时换成
   *   真 `parentTaskId` / `dependsOn`。面板把清单单项预填进既有新建任务弹层（一项时），或多张
   *   草案走「智能拆单」确认弹层，用户点「创建」才真发 createTask——本面**不建单、不落库、
   *   不占并发名额**，幂等键与 `pending_approval` 门控都留在 createTask 那条路上。
   *   一次最多 5 张（超出按创建顺序截尾），拆不拆、拆几张由理解智能体判断。
   * - 失败 `{ error: 'parse_failed', raw: string }`（智能体回了，但回的不是能收拢成计划的草案，
   *   含边引用不存在 / 依赖成环）/
   *   `{ error: 'timeout' }`（60s 墙钟内没回）/ `{ error: 'run_failed', raw: string }`（会话通道本身
   *   起不来，例如宿主缺 terminal 面）。三条都让面板退化成普通空弹层，**用户原话留在 prompt 里**。
   *   `raw` 是截断并脱敏后的产物（含 token 形状的值一律替换为 `[redacted]`），长度上限见实现。
   * 实现 `worker/handlers/draft-task.mjs`：起一个短预算无头 qoder-cli 会话（`--max-turns 5` + 60s 墙钟
   *   双闸，`--permission-mode plan` 只读档——理解一句话不需要写文件或跑命令），提示词是固定的
   *   「把用户的话翻译成 createTask 参数 JSON」指令 + 项目清单 + 用户原话。
   * 硬约束（本面的契约，不是实现细节）：
   * - **草案永不含 `model` 键**：模型档位只能来自 worker 启动配置 `FLEET_CONSOLE_HEADLESS_MODEL`
   *   （`fleet.createTask` 不接受该键、tasks 表无该列），智能体就算输出了也在 worker 侧丢掉，
   *   不透传给面板。
   * - **不接触凭据**：本面不读宿主 secrets、不把 token 拼进提示词；产物里的 token 形状一律脱敏。
   */
  draftTask: 'fleet.draftTask'
}

export const EVENTS = {
  /**
   * payload = FleetSnapshot，但**不保证是全量**：worker 的 `fitPost` 在 256KiB 超限时会裁掉
   * 非活动任务（裁到底甚至只剩 `tasks: []`），并在这一帧上置 `truncated: true`。实测 2026-12-14：
   * 200 行、0 个活动任务的库，拉取侧 740,565 字节 / 200 行，推送侧 553 字节 / 0 行——把它当全量
   * 整体替换，板面就会在「有数据」与「空板」之间按轮询节奏跳闪。
   * 消费端口径见 FleetSnapshot.truncated：带这个标记的帧只当「该重拉」的信号。
   */
  state: 'fleet.state'
}

/**
 * GitHub token 在宿主加密存储里的唯一键名。**写入口与读取侧必须共用这一个常量**——
 * 两端各写一份字面量是典型静默失效点（写进去了、PR 通道读不到，且没有任何报错）。
 * 写侧：`fleet.setGithubToken`；读侧：`worker/main.mjs` 的 `createGithubTokenProvider`。
 */
export const GITHUB_TOKEN_SECRET_KEY = 'github_token'

/**
 * 写入时刻的落点键（`orca.storage` JSON KV，值是 ISO 字符串）。这里**只**存时刻，
 * 不存 token、不存长度、不存任何指纹——宿主没有「上次写入时间」读数，审核人又需要它来
 * 区分「这次注入的」和「上次的」，所以由写入口自己记一条。
 */
export const GITHUB_TOKEN_SET_AT_STORAGE_KEY = 'github_token_set_at'

/** @typedef {import('./fleet-core.mjs').TaskStatus} TaskStatus */
/** @typedef {import('./fleet-core.mjs').BoardLane} BoardLane */

/**
 * 单条任务事件（TaskView.events 的元素，按时间新→旧）。
 * @typedef {Object} TaskEventView
 * @property {string} kind 机器事件 kind（launched / needs_you / timeout / …）
 * @property {string} text 人读文本（observer 摘要；无文本为空串）
 * @property {string} at ISO 时间
 */

/**
 * why 决策链单条（fleet.why 的 chain 元素，新→旧）。
 * @typedef {Object} WhyChainEntry
 * @property {string} at ISO 时间
 * @property {string} kind 机器 kind（时间线事件 kind / intervention kind / audit kind）
 * @property {'event'|'audit'|'intervention'} source 来源（intervention = 人工干预记录，
 *   audit = store 审计（detail 带 taskId 的 task.* 条目），event = 任务时间线其余事件）
 * @property {string} text 人读摘要（与 TaskEventView.text 同一套截断口径）
 */

/**
 * 看板单张卡片 / 一条任务的完整视图，snapshot.tasks 的元素。
 * @typedef {Object} TaskView
 * @property {string} id
 * @property {string} title
 * @property {TaskStatus} status
 * @property {BoardLane} lane
 * @property {string} projectId
 * @property {string} agentKind
 * @property {string|null} base
 * @property {string|null} branch
 * @property {string|null} worktreeName
 * @property {string|null} startedAt ISO 时间；未开始为 null
 * @property {string} updatedAt ISO 时间
 * @property {number} elapsedMs
 * @property {number|null} timeoutSec
 * @property {{ turns: number|null, tokens: number|null }} usage
 * @property {{ kind: 'approve'|'paused'|'timeout', question: string|null }|null} needsYou
 * @property {{ diffStat: string|null, prUrl: string|null }|null} review
 * @property {string|null} [paneKey] 终端 pane id（任务时间线最近一条 'launched' 事件的
 *   paneKey，= orca terminalId），聚焦终端（action 'focus'）与 PRD F-503 用；
 *   worker 未实现 / 未派发时缺省，编辑器须容忍无此字段
 * @property {string|null} lastEvent 最近一条时间线摘要
 * @property {boolean} unseen 有新事件且用户没看过
 * @property {string[]} [dependsOn] 上游任务 id 列表（F-106 拆单依赖；observer 投影 store 行的
 *   depends_on 列，经 normalizeDependsOn 归一：无重复、无空串）；store 行没这一列（老库/替身）时
 *   字段整体缺省，编辑器须容忍无此字段
 * @property {string|null} [parentTaskId] 父任务展示 id（S1 / F-701 血缘，不参与门控）。
 *   observer 投影 store 行的 parent_task_id 列（`worker/observer/observer.mjs` 的 `taskParentTaskId`）：
 *   有列无父 → null，仅当行上根本没有该列（老库 / 替身快照）时字段整体缺省，看板按「无从得知」处理。
 * @property {string|null} [runId] 这一条事件属于哪一轮派发（S5 / F-707 按轮次展开决策链）。
 *   observer 只投影 store 行的驼峰 `runId` 列（库列名是 `run_id`，两套 store 的 listEvents 出口
 *   都改名 runId），三态与 parentTaskId 同一套口径：
 *   - 非空字符串 → 属于这一轮；
 *   - `null` → 列在、但确认这一条不属于任何一轮；
 *   - **字段整体缺省** → 这一列无从得知（老替身快照；sqlite 出口永远带该列，生产不会缺省）。
 *   板面把「缺省」与「null」当成两件事：前者说「无法按轮次分组」，后者只是这一条没有轮次。
 * @property {string|null} [sessionId] 这一条派发留下的会话锚点（S5b 补 F-707 剩下那一半：续跑读的就是它）。
 *   observer 只从 `kind === 'launched'` 的 payload.sessionId 投影（`worker/observer/observer.mjs` 的
 *   `eventSessionId`），三态与 runId 同一套口径：
 *   - 非空字符串 → 这一条有可用锚点（值来自 launched payload，**且已过 D84 闸门**）；
 *   - `null` → 列在、但确认这一条没有可用锚点。它有两种原因，**S5d 起由下面那一列 `sessionLost` 分开**
 *     （`true` = 被 D84 判失效，续跑没接上原会话；`false` 或那一列缺省 = 本来就没有——无头首轮天生拿不到，
 *     生产 346 条 launched 里 151 条如此）：证据就在同一条 launched 的 payload 上，不必去 audit 里找；
 *   - **字段整体缺省** → 无从得知：这一行不是 launched，或它的 payload 里根本没有 sessionId 这个键
 *     （老替身 / 裸行）。缺省不等于 null——前者是「这一列没说法」，后者是「确认没有锚点」。
 *   板面只把它当展示证据，不新增任何按会话的操作（会话层仍是 task.paneKey + 既有「聚焦终端」）。
 * @property {boolean} [sessionLost] 这一条 launched 是否被 D84 判为续跑没接上原会话（S5d）。
 *   observer 只从 `kind === 'launched'` 的 payload.sessionLost 投影（`worker/observer/observer.mjs` 的
 *   `eventSessionLost`，判据逐字抄调度器），三态与 sessionId / runId 同一套口径：
 *   - `true` → 这一条被 D84 判失效，它的 `sessionId` 必为 null；
 *   - `false` → payload 带这个键且确认没失效（含脏值 `'true'` / `1`：只有严格 `=== true` 算失效）；
 *   - **字段整体缺省** → 无从得知：这一行不是 launched，或它的 payload 里没有 sessionLost 这个键。
 *   缺省**不写成 false**——别的 kind 的行从没参与过 D84 判定，给个 false 等于宣称「查过，没失效」。
 * @property {TaskEventView[]} [events] 该任务最近事件（新→旧，≤20 条，单条 text ≤512 字符）；
 *   worker 未实现时整体缺省，编辑器须容忍无此字段
 */

/**
 * @typedef {Object} FleetSnapshot
 * @property {number} revision 每次变更 +1
 * @property {boolean} [truncated] **只出现在推送帧**（`EVENTS.state`）：worker 侧 256KiB 裁剪发生过。
 *   带着它的帧是**局部视图**（`tasks` 已按 ACTIVE_STATUSES 裁过，极端情况裁空），语义上不再是全量快照；
 *   拿它整体替换会把这一帧没带上的行从板面上抹掉。口径：`truncated === true` → 只当「该重拉一次」
 *   的触发信号，板面数据以 `fleet.snapshot` 为准；缺省 / false → 这一帧是完整视图，可以整体替换。
 *   拉取路径（`fleet.snapshot`）不过 `fitPost`，因此永不带此字段；`hostSessions.truncated` 是
 *   另一个字段的同名键，别把它当整帧裁剪读过
 * @property {TaskView[]} tasks
 * @property {Array<{ id: string, name: string, active: number, limit: number,
 *   activeIncludingQueued: number }>} projects D66：`active` 是**占槽数**（SLOT_STATUSES
 *   = running + wait_review），与同一行的 `limit`（调度器 projectLimit）同口径可直接相减；
 *   `activeIncludingQueued` 是 store.countActive 的契约口径（ACTIVE_STATUSES，含 queued）。
 *   两个数都在帧里，看板不必再从 tasks 反推排队量。
 * @property {number} [globalCap] 调度器全局并发上限（globalLimit，默认 8）；
 *   编辑器并发名额取 min(globalCap, Σ项目 limit)，缺省时退回 Σ项目 limit
 * @property {{ groups: number, rows: number, maxCopies: number, total: number }} [eventDup]
 *   D83 可观测读数：**全库重复事件行数**。口径 = 按 (task_id, kind, payload) 分组后
 *   `rows` = 多出来的行数（Σ n−1，即「重复了几行」）、`groups` = 重复组合数、
 *   `maxCopies` = 最重复那一组有几份、`total` = events 总行数。基线（审计 §48.26）是
 *   659/8778 = 7.51%；写入侧幂等键（fleet-store v6 dedup_key）生效后，新派发的任务不该再加行，
 *   存量那些会一直留在读数里直到人工决定清理。store 读不到时整体缺省（不是 0）
 * @property {{ items: Array<{ sessionId: string, agent: string|null, title: string|null,
 *   branch: string|null, updatedAt: string|null }>, truncated: boolean }} [hostSessions]
 *   F-724 第 1 轮：**本机**宿主会话里 running 且舰队没有 launched 锚点对应的（只读，不建单不派发）。
 *   通道是 host call `agent.listSessions`（host API ≥1.9 / history:read），它只列本机 local 宿主，
 *   SSH / WSL / paired 宿主的会话永远不在其中——文案不许暗示「全机只有这几个」。
 *   三态同 eventDup / hostIssue：**存在** = 读到了（`items: []` 是「确实没有未纳管会话」）、
 *   **整体缺省** = 没读到（无能力 / 读失败 / 还没轮询过），缺省不等于 0。
 *   ≤20 条按 updatedAt 倒序，超出置 `truncated: true`；不进 tasks、不参与树形父子投影、不占并发名额
 */

/** @returns {FleetSnapshot} */
export function emptySnapshot() {
  return { revision: 0, tasks: [], projects: [] }
}
