# TraeX 接入 Orca

本目录说明 Orca 如何把 TraeX 作为聊天 Agent 使用。内部 Agent 标识为 `trae`，实际启动程序为 `traecli`。

[English](README.md)

## 方案

```mermaid
flowchart LR
    UI[Orca 聊天 / Bot] --> Host[Orca ACP 会话宿主]
    Host -->|traecli acp serve| CLI[TraeX CLI]
    CLI --> Model[TraeX 已登录账号 / 模型]
    Model --> CLI --> Host --> UI
```

- 注册 `trae` 为原生聊天及 Bot 可用 Agent，并接入权限、技能项目和会话命名流程。
- 复用 Orca 的 ACP 宿主，执行 `traecli acp serve`，最低版本为 `0.221.0`。
- 通过 `traecli models --json` 发现模型；列表中的 `name` 同时作为显示名和 ACP 模型选择值。
- 通过 `TRAE_HOME` 绑定宿主用户的 `.trae` 账号目录；CLI 查找目录包括 `~/.local/bin` 和 `~/.bin`。
- 新建会话时，把 Orca 指令放入 ACP `session/new` 顶层扩展字段 `systemPrompt`，使用 `append` 模式；先核对 Agent 声明的能力。
- 恢复会话优先使用 ACP `resume`；初始指令由 TraeX 随会话保存，恢复时不重新替换。

主要实现入口：

| 职责                               | 文件                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------- |
| 启动、模型发现、账号绑定、指令注入 | `src/main/trae/trae-acp-launch-spec.ts`                                                 |
| ACP 指令和会话扩展                 | `src/main/acp/launch/acp-instructions.ts`、`src/main/acp/protocol/acp-session-setup.ts` |
| 登录提示                           | `src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts`             |
| Bot 可选 Agent / 技能项目          | `src/shared/bots/bot-agents.ts`、`src/shared/bots/bot-skill-projects.ts`                |

## 使用方法

1. 在实际运行 Orca Agent 的宿主上安装 TraeX CLI，并让该用户的新登录 Shell 可以找到 `traecli`。本地桌面和远端宿主分别使用各自的 CLI 与账号。
2. 在该宿主用户下检查并登录：

   ```bash
   traecli --version
   traecli login
   traecli models --json
   ```

   从另一台设备完成远端登录时，使用：

   ```bash
   traecli login --sso-device
   ```

3. 在 Orca 的聊天 Agent 选择入口选择 TraeX（标识 `trae`），选择实际发现的模型，新建聊天并发送问题。
4. 创建或编辑 Orca Bot 时选择同一个 Agent，并指定工作目录，确认 Bot 自身的聊天可用。
5. 关闭后重新打开会话，确认会话历史和后续问答正常恢复。

TraeX 聊天接入复用 CLI 自身账号配置，无须新增 Orca 专用的 TraeX 配置文件。

## 核验与排查

- 找不到程序：在实际宿主、实际运行用户下检查 `command -v traecli`；确认 Orca 进程能访问对应目录。
- 无模型或登录失效：用同一用户执行 `traecli models --json` 和登录命令，避免在另一个账号目录中登录。
- ACP 启动失败：检查 CLI 版本及 `traecli acp --help`，再查看 Orca 的 ACP 启动日志。
- 无法注入指令：检查 CLI 的 ACP `initialize` 是否声明 `sessionCapabilities.systemPrompt` 对象能力。
- 恢复会话行为异常：检查账号目录、宿主和 TraeX 会话是否仍存在；不要把另一个用户的 `.trae` 目录混入当前运行环境。
