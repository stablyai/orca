# NCA in Orca for macOS

This community branch connects Orca to an existing NCA installation through ACP. It provides native chats, model and reasoning controls, Bot support, and a local account usage row. It contains Orca source only. Each user needs access to NCA and their own sign-in.

本分支通过 ACP 调用已安装的 NCA。请自行安装并登录 NCA，再按下方步骤从源码启动 Orca。上游发行版不含这里的改动。源码不包含 NCA 程序、账号、项目、Bot 记忆或配对信息。

## Quick start / 从源码运行

Use macOS with Xcode Command Line Tools, Python 3.12, Node 24.16 or later in the 24.x series, pnpm 12.18.0, and Bun 1.5.0. See the [Orca development guide](../../.github/CONTRIBUTING.md). Open NCA once and sign in. On each execution host, check that the app provides its matching CLI, ACP adapter and server.

```sh
for tool in nca nca-acp nca-next; do
  test -x "/Applications/NCA.app/Contents/Resources/binaries/$tool" || echo "Missing $tool"
done
```

If anything is missing, install a compatible NCA app before proceeding. The adapter must support `session/options` for model discovery. From a new checkout, run the following commands. The CLI build here skips the global development CLI symlink.

```sh
git clone --single-branch --branch feat/nca-app https://github.com/anzhsoft/orca.git orca-nca
cd orca-nca
pnpm install
pnpm -C mobile install --frozen-lockfile
pnpm run build:packages
node config/scripts/cli-build/build-cli.mjs
node config/scripts/cli-build/verify-cli-bin.mjs --fix-executable --fix-package-json
export ORCA_DEV_USER_DATA_PATH="$HOME/Library/Application Support/Orca NCA Dev"
pnpm dev
```

For later launches, set the same `ORCA_DEV_USER_DATA_PATH` and run `pnpm dev` from the checkout. This separates Orca's profile from a standard installation. NCA still uses your host's NCA account and configuration in `~/.nca` by default.

在 Orca 中添加与 NCA App 完全相同的项目目录，打开已有的主工作区，点新建聊天，选择 **NCA** 和 **Chat**。首次使用检查权限、模型和思考档位。新配置的 NCA 默认请求批准。已有配置请核对自己的权限设置。若看不到 NCA，先检查安装路径、登录状态以及 Orca 的智能体设置。

## Projects and Bots / 项目与 Bot

- Open the exact same directory on both sides. NCA groups sessions by working directory. A clone or Git worktree with the same name can have a different history. Release an active writer before continuing a session in the other app.
- To try a Bot, choose NCA and bind the Bot to the intended project. The Bot keeps its own Home for chat and memory. A new local NCA worker with no explicit placement uses the unique local main workspace of the bound project. If the choice is ambiguous, select a workspace explicitly. For a remote task, select a workspace on the target host.
- Keep conflicting writes separate. A new chat can share a checkout with other chats. An explicit worktree, a retry, or a follow-up can still use a different directory. Existing history is neither copied nor moved.
- Optional project display-name prefixes `NCA · ` and `Codex · ` suggest the corresponding agent in the new-chat picker. They do not create projects or change global settings.
- NCA reads its own tool configuration. Configure MCP in NCA. Bot instructions and memory may be sent to the selected NCA model and stored in that conversation. Keep credentials out of prompts and memory. Full access permits commands without individual approval.

Bot 的主聊天和记忆保存在各自的私有目录。新开发任务优先复用绑定项目的主目录，续聊保留原工作区。若多个任务需要同时修改相同文件，请指定独立工作树。切换到完全访问后，命令可能直接执行。

### Separate checkouts of the same repository / 同一仓库的多个副本

On the machine running the Bot, use **Add project → Browse folder → Open as folder** for each additional clone that needs a separate Bot. Orca preserves the folder’s project identity when it discovers a second local checkout with the same Git remote. It also checks eligible earlier imports when the host starts. Ordinary Git imports retain the usual grouping.

Choose the Bot’s computer first, then select the project by name. Existing Bots keep their current bindings. Verify the checkout path before starting work. The change preserves Git directories, workspace IDs and chat history. It skips ambiguous registrations and leaves previously merged projects with custom members or settings alone.

如果同一台电脑上有多份同源仓库，想给不同 Bot 分别使用，请在「添加项目」中选对电脑，浏览到另一份副本，点击「作为文件夹打开」。后续识别到 Git 时，符合条件的副本会保留独立项目。到 Bot 设置中选择对应项目即可。远端项目需要更新运行任务的那台主机，单独重启本机客户端无法改变远端分组。

## Models and account usage / 模型和用量

AP, TP and GW label Agent Plan, Team Plan and Gateway models. The underlying model IDs are unchanged. While NCA is detected and enabled, the Mac usage row queries the local NCA account through the app's CLI. The visible view refreshes about every two minutes and on opening the menu. It reports used AP and TP quota separately by period and currency. When only input and output counts are available it shows tokens. Account totals may include use outside Orca. No remaining balance or separate Gateway total is inferred.

## Mobile and remote hosts / 手机与远端

Build the matching mobile web bundle before starting the host. For an Orca-managed Apple Silicon Mac, also build the server template before deploying through Orca's SSH host settings.

```sh
pnpm run build:mobile-web
pnpm run build:orcad-template --targets darwin-arm64
```

Install and sign in to NCA on the machine running the task. Use Orca Mobile to pair your own phone with that host. A stock phone client may lack the new agent picker. In that case, open an NCA chat on the host first and select the existing chat from the phone. Remote access requires a running host and a reachable connection. Pairing grants access to host resources. Keep pairing codes private.

每台执行任务的主机都需要单独安装、登录和配对。要在另一台电脑关机时继续工作，请让手机直接连接运行任务的主机。本分支不会配置 SSH、Relay、开机服务或手机授权。

## Optional NCA sidebar sync / 可选目录同步

Automatic registration is off by default. Usually it is enough to open the project once in NCA. To preview missing entries in the current user's default NCA profile, run these commands in the checkout using the same Orca profile path as above.

```sh
export ORCA_DEV_USER_DATA_PATH="$HOME/Library/Application Support/Orca NCA Dev"
pnpm exec esbuild config/scripts/development/nca/desktop-projects.ts --bundle --platform=node --format=cjs --outfile=out/nca-projects.cjs
node out/nca-projects.cjs --preview "$ORCA_DEV_USER_DATA_PATH"
```

The preview reports counts only. Replacing `--preview` with `--once` registers verified existing conversation directories as collapsed entries. `--enable` also watches for new sessions. This can include individual worktrees and Bot Home directories. `--disable` stops automatic additions and leaves existing entries untouched. The helper uses NCA's project API and does not move chats or edit NCA's database directly.

默认不会按任务添加侧栏入口。若只想让会话显示在原项目下，请在两个应用中打开同一目录，并保持自动登记关闭。
