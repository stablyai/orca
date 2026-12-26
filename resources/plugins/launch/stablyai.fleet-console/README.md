> Bundled copy of Fleet Console. Development source: https://github.com/wmym/orca-fleet-console

# Fleet Console —— Orca 插件

多任务派发作战地图：在 [Orca](https://github.com/stablyai/orca) 里按项目并发把任务派给本地 agent，
跟踪运行、护栏、评审与交付。给 Orca 增加一个右栏面板（**Fleet**）和一个 `.fleet` 自定义编辑器（**作战地图看板**）。

- 每个任务在独立 worktree / 分支上执行（分支默认 `fleet-agent/agent-<taskId>`），状态机
  `pending_approval → queued → running → wait_review → done`，失败、暂停、驳回各有明确出口。
- 两种底座：Orca 原生 TUI agent（`qoder` / `qoder-cn` / `claude-code`）与无头 CLI（`qoder-cli`）。
- 护栏钩子（`agent.tool.before` 拦截破坏性 git 命令等）、并发名额、超时与自动续跑、回合上限、熔断。
- 看板：泳道（需要你 / 运行中 / 待审 / 排队 / 完成）、详情抽屉（事件流 / diff 分页 / 为什么 / 回收提示）、
  新建任务弹层、搜索与过滤；右栏面板、状态栏项、通知与命令面板命令。
- 评审通过后可把任务分支推到 fork 并向上游开 PR（需要 GitHub token，见下文「配置」）。
- 单一事实来源：插件自有 SQLite（`node:sqlite`），worker 重启后调度状态可恢复。

## 安装

要求：Orca `>= 1.4.291`（宿主自带 Node ≥ 22.5，worker 用到 `node:sqlite`）。

### 从 GitHub 安装（推荐）

```bash
# 1) 第一次跑只取审批串：本插件是 trusted-worker（全权限、跑代码），Orca 会先停下并打印 Fingerprint
orca plugin install wmym/orca-fleet-console --json        # → approval_required，退出码 3

# 2) 带着打印出的指纹正式安装
orca plugin install wmym/orca-fleet-console --approve ap1-…

# 3) 核对状态
orca plugin list --json
```

安装会取最新的 `vX.Y.Z` 标签（没有标签则取默认分支），并固定到确切提交。发布者是仓库 owner，
所以插件键是 `wmym.fleet-console`。若未启用：`orca plugin enable wmym.fleet-console`。

### 从发布包安装（离线）

每次发布在 [Releases](https://github.com/wmym/orca-fleet-console/releases) 附 `fleet-console-<version>-<shortsha>.zip`（运行面源码）与
`fleet-console-<version>-<shortsha>.CHECKSUMS.txt`（zip 与逐文件 SHA-256、宿主读数、安装命令）。
解包后把目录当作本地文件夹安装（发布者按 `local` 派生）：

```bash
orca plugin install <解包后的 fleet-console 目录> --json          # 取指纹
orca plugin install <解包后的 fleet-console 目录> --approve ap1-…
```

如果同名插件正以开发方式加载，先 `orca plugin dev unload <该目录>`——开发路径会覆盖同键安装态。

## 使用

启用后点状态栏「舰队」，或命令面板执行 **Fleet: 打开作战地图**；也可以新建/打开任意 `.fleet` 文件进看板。
右栏面板 **Fleet** 显示并发名额、需要你处理与待审计的条目。

首次在 Orca 里为某个项目派发任务前，先在看板里选择项目、填写标题与简报；任务先进入 `pending_approval`，
批准后由调度器按并发名额派发。

## 权限与安全（如实）

- 执行形态 `trusted-worker`：worker 是独立 Node 进程，以你的本机账号权限运行（非沙箱）。
  它会 spawn `git` / `gh` / 无头 CLI，在工作区和 worktree 里读写本地盘。
- manifest 声明的能力：`workspace:read/write/create`、`agent:read/launch`、`terminal:send/read`、
  `notifications:show`、`history:read`、`storage:own`、`settings:own`、`secrets:own`。
- 贡献点：1 个面板、1 个 `.fleet` 自定义编辑器、1 个新建文件项、2 个状态栏项、5 条命令，
  订阅 `agent.status.changed`，3 个钩子（`workspace.create.before` / `agent.prompt.before` / `agent.tool.before`）。
- 因为如此，Orca 安装时会要求显式 `--approve`：审批串绑定「插件 + 版本 + 文件 + 权限」，改任何字节都会变。
- 无头底座默认以 `bypass_permissions` 权限模式运行 `qodercli`（无头 run 没有审批通道，否则 agent 无法写文件、
  无法提交），可用任务级 `permissionMode` 降档。详见 [docs/dev-guide.md](https://github.com/wmym/orca-fleet-console/blob/main/docs/dev-guide.md) §5。

## 配置与数据

| 项                | 位置 / 方式                                                                          | 说明                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 任务库 SQLite     | Orca userData 下 `plugins-data/<插件键>/fleet.db`                                    | 插件键：GitHub 安装为 `wmym.fleet-console`，dev 加载为 `local.fleet-console`；可用环境变量 `FLEET_CONSOLE_DATA_DIR` 覆盖目录。两者数据目录不同，切换安装方式不会自动迁移 |
| GitHub token      | 插件自有加密 secrets（`secrets.json.enc`，由系统 keyring 保护），键名 `github_token` | 仅在 PR 通道使用：只在内存与子进程 env 中存在，不入库、不落盘、不进日志；缺失时 approve 照常成功，只是跳过开 PR                                                          |
| 本地直连 git 例外 | 插件设置 `allowLocalDirectGit`（默认开）                                             | 控制 worker 是否允许在 workspace/worktree 里直接跑只读 git（diff 分页、改动统计等）                                                                                      |
| 并发上限等        | worker 内部 KV / 默认值                                                              | 全局并发默认 8、每项目默认 3；详见 [docs/dev-guide.md](https://github.com/wmym/orca-fleet-console/blob/main/docs/dev-guide.md) §3.3                                      |

PR 通道默认只映射了 `deeptutor` 一个项目（`worker/host/pr-map.mjs`），其余项目 approve 后跳过开 PR 并记审计；
运行期映射可通过 worker KV 覆盖。

## 开发

```bash
# 环境：Node >= 22.5
npm install
npm test                                   # vitest，70 个测试文件（worker / editor / src / shared）

# 开发方式加载到本机 Orca（钩子、监视重载；插件键为 local.fleet-console）
orca plugin dev load .
orca plugin logs local.fleet-console
orca plugin dev unload .
```

- `orca plugin validate .` 做 manifest 与产物校验；`orca plugin release-entry .` 打印当前提交对应的 catalog release 条目。
- 结构与实现说明见 [docs/dev-guide.md](https://github.com/wmym/orca-fleet-console/blob/main/docs/dev-guide.md)，其余回归/设计记录在 [docs](https://github.com/wmym/orca-fleet-console/tree/main/docs)。

```
orca-plugin.json          manifest（贡献点、能力、设置）
shared/                   契约层：状态机 / 协议 / store 契约（worker、editor、测试三方共用）
worker/main.mjs           worker 入口：接线 store / runner / scheduler / observer / hooks / 请求面
worker/store/             node:sqlite 存储层
worker/scheduler/         调度器：并发、认领、超时与续跑、熔断、事件回流
worker/host/              宿主桥：orca-host → orca-runner → task-actions / git-diff / pr-map
worker/hooks/             护栏钩子
worker/github/            fork + PR 通道
worker/observer/          快照合成与推送
worker/surface/           命令 handler / 状态栏 / 通知
editor/                   看板 UI（customEditor 入口 + 投影纯函数）
src/                      右栏迷你面板与视图模型投影
testing/orca-stub.tsx     vitest 里替 `orca` 模块打桩
docs/                     开发说明与实现记录
```

## 已知限制

- 主要在 Windows + Orca 1.4.295 + 本机 `qodercli` 上验证；WSL / SSH 多宿主未测。
- 看板不读 `.fleet` 文件内容，它只是入口。
- 成本护栏只记账（turns / tokens），不做实时成本拦截；硬拦截靠超时与回合上限。
- 从 GitHub 安装与 dev 加载的插件键不同（`wmym.fleet-console` vs `local.fleet-console`），数据目录各自独立。
- 以中文界面为主。

## License

[MIT](LICENSE)
