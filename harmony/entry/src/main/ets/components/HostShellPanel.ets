import { HostManager } from '../core/app/host-manager';
import { HostProfile } from '../core/model/host';
import { ConnectionState } from '../core/transport/rpc-types';
import { WebShellView } from './WebShellView';

@Component
export struct HostShellPanel {
  @Prop host: HostProfile = {
    id: '',
    name: '',
    endpoint: '',
    publicKeyB64: '',
    lastConnected: 0,
    createdAt: 0
  };
  onBack: () => void = () => {
  };

  @State connection: ConnectionState = 'disconnected';
  private unsubscribe: (() => void) | null = null;

  aboutToAppear(): void {
    this.connection = HostManager.getState(this.host.id);
    this.unsubscribe = HostManager.subscribe(this.host.id, (state: ConnectionState) => {
      this.connection = state;
    });
    HostManager.connect(this.host);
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
    Column() {
      Row({ space: 10 }) {
        Button('←')
          .fontSize(18)
          .width(40)
          .height(40)
          .backgroundColor(Color.Transparent)
          .fontColor($r('app.color.text_primary'))
          .onClick(() => {
            this.onBack();
          })
        Column({ space: 2 }) {
          Text(this.host.name)
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.statusLabel())
            .fontSize(12)
            .fontColor(this.statusColor())
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .padding({ left: 8, right: 16, top: 6, bottom: 6 })
      .width('100%')
      .backgroundColor($r('app.color.bg_panel'))
      .border({ width: { bottom: 1 }, color: $r('app.color.border_subtle') })

      WebShellView({ host: this.host })
        .width('100%')
        .layoutWeight(1)
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.bg_base'))
  }
}
