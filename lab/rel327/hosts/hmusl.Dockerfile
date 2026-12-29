FROM alpine:3.22
RUN apk add --no-cache openssh bash git procps python3 curl coreutils shadow iproute2 findutils grep && adduser -D -s /bin/bash -u 1000 tester && usermod -p '*' tester && chmod 700 /home/tester && mkdir -p /run/sshd
COPY entry.sh /entry.sh
RUN sed -i 's/ -o UsePAM=yes//' /entry.sh && sed -i 's/^AllowTcpForwarding no/AllowTcpForwarding yes/' /etc/ssh/sshd_config
CMD ["/bin/sh", "/entry.sh"]
