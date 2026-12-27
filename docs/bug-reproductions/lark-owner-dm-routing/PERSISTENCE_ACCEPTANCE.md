# 持久化最终验收

本次在 `ed7b914ab254c9ec8646520ac9ffcc843c96df01` 的实现上追加验收；没有发现需要修改的生产代码。

## 用例与结果

所属文件：`src/main/external-conversations/local-dm-own-chats.test.ts`。

新增用例：`routes the first owner DM after fresh service and connection recreation for selected, current Home, and independent modes`。

每次保存模式后，测试停止旧 `LarkHostService`、刷写状态、重新打开同一份 SQLite journal，并从原临时文件创建新的 `LarkCredentialStore`、`LarkStateStore`、宿主服务和 WebSocket 连接。等待新服务连接状态为 `connected` 后，才从 loopback `FakeLarkServer` 发送第一条普通主人私聊。

`received(sessionId, messageId)` 检查实际写入该 session 的用户消息中，`connectorDelivery.deliveryId` 是否等于本次飞书消息 ID；以下断言不是设置字段读写检查。各次入站后还模拟完成相应 native turn，并断言假飞书服务器收到对应回复。

| 重建后模式   | 第一条普通私聊                          | 必须写入                  | 必须未写入                                    | 结果 |
| ------------ | --------------------------------------- | ------------------------- | --------------------------------------------- | ---- |
| 指定已有会话 | `om_selected_first_after_recreation`    | 原指定 session `00000060` | 原独立 session `00000001`、旧 Home `00000000` | 通过 |
| 跟随 Home    | `om_home_first_after_recreation`        | 当前 Home `00000061`      | 旧 Home `00000000`、指定 session `00000060`   | 通过 |
| 切回独立     | `om_independent_first_after_recreation` | 原独立 session `00000001` | 指定 session `00000060`、当前 Home `00000061` | 通过 |

在三个重建后的模式中，随后发送的显式私聊话题 `omt_owner_persistent_topic` 均继续写入它自己的原 session `00000002`，并断言未进入对应普通私聊目标。

本次运行：

- `ORCA_BACKGROUND_LAUNCH=1 pnpm test src/main/external-conversations/local-dm-own-chats.test.ts --maxWorkers=2`：1 个文件、3 项测试通过，包含新增验收及原有两项隔离/回传回归。
- `ORCA_BACKGROUND_LAUNCH=1 pnpm tc:node`：25,214 个文件无类型错误。
- 正常本地提交钩子运行 scoped lint、AST 检查和格式检查；不使用跳过校验选项。

原实现提交另有 8 个相关文件共 39 项测试，以及 Node/Web/CLI 类型、代码质量、RPC 和本地化目录的通过记录；本次没有无目的地重跑这些已完成的检查。

## 切换、回传与隐私的既有证据

同一文件的 `Lark owner selection reuses real local sessions, fences changes and pairing, and keeps private desktop turns off the wire` 已通过，明确覆盖：

- 切换前已接受的请求仍在原 session 完成；`reply accepted before switch` 仍回到原主人私聊。新增显式断言 `worker result after selection switch` 在选择已变为 Home 时仍从原指定 session 回传；相关 worker 结果通过原请求所属会话和 outbox 回传，不会因选择变化而复制到另一桌面 session。
- 原指定 session 的 `selected worker across restart` 在离线时保持未发送，重建连接并重开 SQLite journal 后才回传。
- 已进入 pre-run、尚未提交的消息遇到设置切换时，被 admission 校验拒绝并通知；断言旧 Home 没有多出消息，不会静默改投。
- 关闭目标后再发送普通主人私聊，会收到目标不可用通知，原指定 session 的消息数量不变。目标忙于无关桌面回合、无权限或存在冲突外部链接时同样拒绝，不自动创建替代会话。
- 解除主人配对后，已排队的 `revoked pending report` 和后续 `revoked owner report` 都不回传；其他成员原有的请求仍收到回复。
- `desktop private answer` 与 `private desktop result` 不出现在飞书发送记录中。

`src/main/lark/lark-prompt-lifecycle.test.ts` 中的 `keeps local desktop questions private on a selected owner session while posting its connector questions` 也已通过：本地桌面产生的 `PRIVATE_DESKTOP_PROMPT` 不发送，而同一 session 的 connector 提问 `OWNER_REQUEST_PROMPT` 正常到达主人私聊。

同步范围因此是：飞书请求进入同一个真实 native session，其请求回复及有归属证明的关联 worker 跟进回传；不广播历史、无关桌面消息/回复或本地提问。切回独立只改变后续普通私聊的路由，不撤回切换前已经接受的请求；解除配对会撤销主人自选会话的回传权限。

## 测试层级与未覆盖部分

本次属于服务/连接重建的集成验收：飞书 HTTP/WebSocket 是 loopback 模拟服务，路由、seam、凭据/状态文件、SQLite 入站及 outbox 路径使用真实代码；native host 的消息接收、回合完成和 retained session 集合由现有夹具模拟。

同一个 seam、native session 夹具和 Bot 元数据对象保留在测试进程中；Home 指针由夹具更新。因此没有验证整个 Orca 进程退出后的所有 native session 元数据恢复，也没有执行真实桌面 `/new` 的 Home/worker 交接生命周期。

没有连接真实飞书或 AI provider，没有启动已安装的 Orca、读取用户数据，未验证完整 Electron、Windows/Linux 执行或远端/手机配置。本次仅增加回归和验收文档，本地提交，不推送、不发布。
