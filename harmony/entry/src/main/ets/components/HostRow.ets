import { HostManager } from '../core/app/host-manager';
import { HostProfile } from '../core/model/host';
import { ConnectionState } from '../core/transport/rpc-types';

@Component
export struct HostRow {
  @Prop host: HostProfile = {
    id: '',
    name: '',
    endpoint: '',
    publicKeyB64: '',
    lastConnected: 0,
    createdAt: 0
  };
  onOpen: (host: HostProfile) => void = () => {
  };
  onEdit: (host: HostProfile) => void = () => {
  };

  @State connection: ConnectionState = 'disconnected';
  private unsubscribe: (() => void) | null = null;

  aboutToAppear(): void {
    this.connection = HostManager.getState(this.host.id);
    this.unsubscribe = HostManager.subscribe(this.host.id, (state: ConnectionState) => {
      this.connection = state;
    });
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }

  private statusLabel(): string {
    if (this.connection === 'connected') {
      return '已连接';
    }
    if (this.connection === 'connecting' || this.connection === 'handshaking') {
      return '连接中…';
    }
    if (this.connection === 'reconnecting') {
      return '重连中…';
    }
    if (this.connection === 'auth-failed') {
      return '认证失败';
    }
    return '未连接';
  }

  private statusColor(): Resource {
    if (this.connection === 'connected') {
      return $r('app.color.status_green');
    }
    if (this.connection === 'auth-failed') {
      return $r('app.color.status_red');
    }
    if (
      this.connection === 'connecting' ||
      this.connection === 'handshaking' ||
      this.connection === 'reconnecting'
    ) {
      return $r('app.color.status_amber');
    }
    return $r('app.color.text_muted');
  }

  build() {
    Column({ space: 6 }) {
      Row({ space: 10 }) {
        Circle()
          .width(8)
          .height(8)
          .fill(this.statusColor())
        Text(this.host.name)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Text('编辑')
          .fontSize(13)
          .fontColor($r('app.color.text_secondary'))
          .padding({ left: 8, right: 4, top: 4, bottom: 4 })
          .onClick(() => {
            this.onEdit(this.host);
          })
      }
      .width('100%')

      Text(this.host.endpoint)
        .fontSize(12)
        .fontColor($r('app.color.text_muted'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
      Row({ space: 6 }) {
        Text(this.statusLabel())
          .fontSize(12)
          .fontColor(this.statusColor())
      }
      .width('100%')
    }
    .padding(12)
    .width('100%')
    .borderRadius(10)
    .backgroundColor($r('app.color.bg_raised'))
    .onClick(() => {
      this.onOpen(this.host);
    })
  }
}
