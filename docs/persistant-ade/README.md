# Persistant ADE 隔离运行方案

这套 ADE 和官方 Orca 共用代码能力，但使用独立的控制面、数据根、配对身份和 systemd 服务。官方 Orca 继续使用自己的 `~/.orca`、`~/.orca-remote` 和 6800 端口。ADE 默认使用以下边界。

```text
~/.persistant-ade/
├── data/                 ADE 的数据库、配对密钥、hooks 和运行状态
├── runtime/              ADE 自己 staging 的 orcad 和 Node 运行时
├── provider-home/        ADE 的 HOME、Codex HOME、Claude 配置目录
└── (systemd user unit)   ~/.config/systemd/user/persistant-ade.service

官方 Orca
├── ~/.orca/
├── ~/.orca-remote/
└── 127.0.0.1:6800

Persistant ADE
└── 127.0.0.1:6810
```

## 已实现

- `orca ade profile` 输出全部隔离路径和 AI Provider 环境
- `orca ade doctor` 只检查 6810，不访问官方 6800
- `orca ade service render` 只生成 systemd unit，不写文件
- `orca ade service install` 显式安装并启动独立服务
- 启动前拒绝官方 `.orca`、`.orca-remote` 目录和 6800 端口
- 独立 `ORCA_INSTANCE_ID`，避免配对身份复用
- 独立 `CODEX_HOME` 和 `CLAUDE_CONFIG_DIR`，避免会话数据库和锁文件相互污染
- systemd 资源边界包含 `MemoryMax=8G`、`CPUQuota=400%`、`TasksMax=1024` 和 `NoNewPrivileges`

## 只读验证

在生成的 CLI 构建可用时，可以先执行下面两条命令。它们不会安装或启动任何服务。

```bash
orca ade profile --json
orca ade service render --command /absolute/path/to/orca --json
```

看到 `data`、`runtime`、`provider-home` 都位于 `.persistant-ade` 下，并且端口是 6810 后，才进入安装阶段。

## 安装阶段

服务器没有桌面 Orca 应用时，使用 direct orcad 模式。先把一份 orcad 包复制到 ADE 自己的 runtime 目录。源目录可以来自当前官方运行时，复制完成后官方更新不会替换这份副本。

```bash
orca ade runtime stage \
  --source /path/to/current/orcad.js
```

然后使用 staging 命令返回的 `stagedNode` 和 `stagedEntry`。两者来自同一个构建。安装动作会写入当前用户的 systemd unit，并启动 ADE。没有运行这条命令前，仓库代码不会触碰服务器。

```bash
orca ade service install \
  --command /home/ec2-user/.persistant-ade/runtime/runtimes/<hash>/bin/node \
  --runtime-entry /home/ec2-user/.persistant-ade/runtime/orcad/orcad.js \
  --pairing \
  --pairing-address 127.0.0.1 \
  --port 6810 \
  --bind 127.0.0.1
```

安装后验证。

```bash
systemctl --user status persistant-ade.service
orca ade service status --json
orca ade doctor --json
ss -ltnp | grep ':6810'
```

生成 ADE 自己的桌面或手机配对链接。它会读取 ADE 的运行时元数据，不会读取官方 Orca 的配对密钥。

```bash
orca ade pair
orca ade pair --mobile
orca ade pair devices
```

当前服务器上的 ADE 已安装为 `persistant-ade.service`，监听 `127.0.0.1:6810`，并且已经显式启用配对。Windows 客户端连接时，先建立本地隧道。

```bash
ssh -N -L 6810:127.0.0.1:6810 <server-user>@<server-host>
```

在服务器上生成链接时使用 `--address 127.0.0.1`。然后把输出的 `orca://pair?...` 链接粘贴到 Windows Orca 的“远程 Orca 服务器”添加入口。Windows 端的 127.0.0.1 会通过上面的隧道到达 ADE，不会到达官方 6800。

停止和移除 ADE 时只执行下面的命令。它不会停止官方 Orca。

```bash
orca ade service uninstall
```

## Provider 凭据原则

ADE 不共享完整的 `~/.claude` 或 `~/.codex`。这些目录包含会话记录、SQLite、锁文件和运行状态。后续接入真实 AI 账号时，应把凭据复制到 `provider-home/.claude` 和 `provider-home/.codex`，或者在 ADE 的独立环境中重新登录。复制前需要先确认各工具的凭据文件格式和刷新策略。

### 在 ADE 中登录和管理 AI 账号

不要在未切换环境的服务器 shell 中执行 `orca account add`。先加载 ADE 自己的环境。

```bash
eval "$(orca ade env --shell)"
orca account list
orca account add --agent claude
orca account add --agent codex
```

更方便的方式是直接使用 ADE 前缀命令，它会自动加载同一套隔离环境。

```bash
orca ade account list
orca ade account add --agent claude
orca ade account add --agent codex
```

这些命令会把账号写入 `~/.persistant-ade/provider-home` 和 ADE 数据根。官方 Orca 使用的
`~/.claude`、`~/.codex` 和 `~/.orca` 不会被读取或修改。关闭当前 shell 后环境变量也会消失。

脚本同时保存 `PERSISTANT_ADE_*` 路径变量，所以在同一个 shell 中执行 `orca ade pair`、
`orca ade doctor` 或 `orca ade service status` 仍会指向刚才的 ADE 配置，不会因为 `HOME`
切到 provider 目录而生成第二套嵌套配置。

同样的保存路径规则也适用于 `orca ade runtime stage`。即使当前 shell 已经执行过上面的
`eval`，runtime 仍会放进原来的 `.persistant-ade/runtime`，不会放进
`.persistant-ade/provider-home/.persistant-ade`。

## 当前边界

- 独立服务已经安装在服务器，systemd 状态和 6810 端口已验证
- 官方 Windows 和手机 Orca 不会自动发现 ADE。ADE 需要单独的配对入口或后续的网页/PWA 客户端
- ADE 的 Claude、Codex 账号目录已经隔离，当前账号列表为空，真实登录和长流程仍需单独验收
- 手机接入需要 relay 或可从手机访问的 pairing address，当前只验证了本机配对链接
- ADE runtime 的构建版本来自当前源码包，可能和官方 Orca 发布版本不同。协议配对和状态调用已验证，Windows 真机兼容性仍需单独验收
- 资源限制是保护官方 Orca 的第一层边界，仍需结合服务器总内存和同事工作负载调整

## 验收顺序

1. 在本地构建和空上下文代码审查通过
2. 在服务器只运行 `profile`、`render` 和静态隔离检查
3. 记录官方 `.orca` 和 `.orca-remote` 的校验值
4. 安装 ADE 服务并确认 6800 的官方服务仍在线
5. 用独立客户端或 SSH 隧道配对 6810
6. 并行跑短时 Codex、Claude 和 Persistant 编排测试
7. 进行长时多会话、重启恢复和资源上限测试
8. 最后再做桌面面板和手机入口
